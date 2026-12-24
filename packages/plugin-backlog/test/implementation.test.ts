import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { verifyWholeSpecRecord } from '../../plugin-workflows/src/host/adoption.ts'
import { createAutomationReceiptService } from '../../plugin-workflows/src/host/automation-receipt.ts'
import { loadShippedDefinitions } from '../../plugin-workflows/src/host/definitions.ts'
import { currentSpecDigest } from '../../plugin-workflows/src/host/evidence.ts'
import { evaluateArchiveGate } from '../../plugin-workflows/src/host/gates.ts'
import { defaultGit } from '../../plugin-workflows/src/host/git.ts'
import { HostAuth } from '../../plugin-workflows/src/host/host-auth.ts'
import { listReceipts, readReceipt } from '../../plugin-workflows/src/host/receipts.ts'
import { sectionReviewDigest } from '../../plugin-workflows/src/host/review.ts'
import { reviewInputTree } from '../../plugin-workflows/src/host/review-snapshot.ts'
import {
  assignmentReviewStatus,
  type ReviewSettledEntry,
} from '../../plugin-workflows/src/host/review-status.ts'
import { sectionRecordId, taskIdOf } from '../../plugin-workflows/src/host/tasks.ts'
import { type CommandResult, type CommandRunner, RELEASE_TIMEOUT_MS } from '../src/host/command.ts'
import { parseBacklogConfig, readBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import {
  type AutomationReceiptApi,
  advanceLanes,
  archivedChangeName,
  buildImplementationTool,
  commitArchive,
  composeBatches,
  dispatchLanes,
  type ImplementationCandidate,
  laneHandoffFile,
  laneReviewStarts,
  laneReviews,
  nextVersion,
  openImplementationPullRequest,
  openReleasePullRequest,
  planRelease,
  prepareArchive,
  pushEnvironment,
  type ReviewStatusApi,
  resolveChangeWorkspace,
  selectEligibleChanges,
  startDirectImplementation,
  unarchiveChange,
  writeCloseoutPlan,
} from '../src/host/implementation.ts'
import type { IssueSessionApi } from '../src/host/issue-delivery.ts'
import { planReleaseWindow } from '../src/host/release.ts'
import {
  acquireCheckoutLock,
  acquireLease,
  appendJournalEntry,
  clearClaimRecord,
  consumeReviewEvidence,
  journalFile,
  readCheckoutLock,
  readClaimRecord,
  readIssueBinding,
  readJournal,
  readMonitorRecord,
  releaseCheckoutLock,
  reserveIssueBinding,
  stateDirectory,
  updateIssueBinding,
  writeApproval,
  writeClaimRecord,
  writeIdentity,
  writeIssueBinding,
  writePresentation,
  writeTaskBinding,
} from '../src/host/state.ts'
import { buildClaimTool, type HostSeams } from '../src/host/tools.ts'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
/** The live clock the safe-point checks read in these tests. */
const CLOCK = (): number => NOW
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

let latestTempRoot = ''

async function tempRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'backlog-implementation-'))
  latestTempRoot = directory
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  // A real automation checkout is the one the bootstrap recorded; a mutating
  // action refuses anywhere else, so every workspace starts bound.
  await writeTaskBinding(directory, { checkout: directory, jobs: {} })
  return directory
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function changeWorkspacePath(root: string, change = 'auth'): string {
  return join(dirname(root), `${basename(root)}-change-${change}`)
}

function failed(stderr = 'stub failure'): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}

interface RecordedCall {
  readonly command: string
  readonly args: readonly string[]
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

class Stub implements CommandRunner {
  readonly calls: RecordedCall[] = []

  constructor(
    private readonly handle: (command: string, args: readonly string[]) => CommandResult,
  ) {}

  run(
    command: string,
    args: readonly string[],
    options?: {
      readonly env?: NodeJS.ProcessEnv
      readonly timeoutMs?: number
      readonly signal?: AbortSignal
    },
  ): Promise<CommandResult> {
    let result = this.handle(command, args)
    if (
      command === 'git' &&
      args[0] === 'show' &&
      result.exitCode === 0 &&
      result.stdout.trim() === ''
    ) {
      const match = /^[0-9a-f]{40}:openspec\/changes\/([^/]+)\/tasks\.md$/u.exec(args[1] ?? '')
      const root = match?.[1] === undefined ? undefined : latestPlanRoots.get(match[1])
      if (root !== undefined) {
        try {
          result = ok(
            readFileSync(join(root, 'openspec', 'changes', match?.[1] ?? '', 'tasks.md'), 'utf8'),
          )
        } catch {
          // Leave the handler's result unchanged when no plan file exists.
        }
      }
    }
    this.calls.push({
      command,
      args: [...args],
      ...(options?.env === undefined ? {} : { env: options.env }),
      ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    })
    return Promise.resolve(result)
  }
}

class CwdStub implements CommandRunner {
  readonly calls: Array<{
    readonly command: string
    readonly args: readonly string[]
    readonly cwd?: string
  }> = []

  constructor(
    private readonly handle: (
      command: string,
      args: readonly string[],
      cwd: string | undefined,
    ) => CommandResult,
  ) {}

  run(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string },
  ): Promise<CommandResult> {
    this.calls.push({
      command,
      args: [...args],
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    })
    return Promise.resolve(this.handle(command, args, options?.cwd))
  }
}

const latestPlanRoots = new Map<string, string>()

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

/** Record this run's confirmed selection of one change at one revision, as `select` does. */
async function selectForDispatch(root: string, change: string, sha: string): Promise<void> {
  await appendJournalEntry(root, {
    kind: 'reservation',
    key: `run-1/${change}/${sha}`,
    phase: 'confirmed',
    runId: 'run-1',
    change,
    data: { sha },
  })
}

async function claimChange(root: string, change: string, sha: string): Promise<void> {
  await writeClaimRecord(root, {
    change,
    ref: `refs/heads/automation/claim/${change}`,
    sha,
    runId: 'run-1',
    attempt: `claim-${change}-${sha.slice(0, 8)}`,
    acquiredAt: NOW,
    expiresAt: NOW + 600_000,
    refSha: sha,
  })
}

/** Clear one change's claim record by the identity it recorded. */
async function clearChangeClaim(root: string, change: string): Promise<void> {
  const claim = await readClaimRecord(root, change)
  await clearClaimRecord(root, change, claim?.runId ?? '', claim?.attempt ?? '')
}

/** Record the automation checkout bootstrap recorded, as a real run finds it. */
async function bindCheckout(root: string, checkout = root): Promise<void> {
  await writeTaskBinding(root, { checkout, jobs: {} })
}

/** The review-status seam: each lane's own worktree names its settled verdicts. */
function laneStatusApi(
  lanes: Readonly<Record<number, Readonly<Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>>>>,
): ReviewStatusApi {
  return {
    summaries: () => Promise.resolve({}),
    assignmentStatus: (workspace, request) => {
      const lane = /-lane-[a-z0-9-]+-(\d+)$/u.exec(workspace)
      const verdicts = lane?.[1] === undefined ? undefined : lanes[Number(lane[1])]
      const unit = request.kind === 'task' ? 'the change' : (request.sectionKey ?? '')
      const keyOf = (title: string): string =>
        /^(\d+(?:\.\d+)*)\.?(?:\s|$)/u.exec(title)?.[1] ?? title.replace(/\s+/gu, ' ').trim()
      const verdict =
        verdicts?.[unit] ??
        Object.entries(verdicts ?? {}).find(([title]) => keyOf(title) === unit)?.[1]
      const checkedTaskIds = request.assignedTaskIds ?? []
      return Promise.resolve({
        status:
          verdict === 'PASS'
            ? ('current-pass' as const)
            : verdict === 'FINDINGS'
              ? ('current-findings' as const)
              : verdict === 'ERROR'
                ? ('current-error' as const)
                : ('pending' as const),
        current: verdict === 'PASS',
        kind: request.kind,
        change: request.change,
        worktree: workspace,
        checkedTaskIds,
        ...(request.runId === undefined ? {} : { runId: request.runId }),
        reason: 'test lane status',
      })
    },
  }
}

/** The implementation Host tool over one workspace and its command seams. */
function implementationTool(
  root: string,
  stubs: {
    readonly git: CommandRunner
    readonly gh: CommandRunner
    readonly openspec: CommandRunner
  },
  reviews: ReviewStatusApi = { summaries: () => Promise.resolve({}) },
  receipts: AutomationReceiptApi = receiptApi(),
  now: () => number = () => NOW,
): ReturnType<typeof buildImplementationTool> {
  return buildImplementationTool({
    resolveRoot: () => root,
    gh: stubs.gh,
    git: stubs.git,
    openspec: stubs.openspec,
    token: () => Promise.resolve('token'),
    reviews: () => reviews,
    receipts: () => receipts,
    readConfig: () => configAt(root),
    now,
  })
}

/** A clock these tests can move between two reads of one operation. */
interface ManualClock {
  readonly read: () => number
  advance(ms: number): void
}

function manualClock(): ManualClock {
  let now = NOW
  return {
    read: () => now,
    advance: (ms) => {
      now += ms
    },
  }
}

/** Replace the workspace's checkout lock with one run's lock under a test clock. */
async function holdRunLock(
  root: string,
  runId: string,
  clock: ManualClock,
  ttlMs = 600_000,
): Promise<void> {
  const held = await readCheckoutLock(root)
  if (held !== undefined) {
    await releaseCheckoutLock(root, held.runId, held.job, held.attempt)
  }
  const git = new Stub((command, args) =>
    command === 'git' && args[0] === 'rev-parse' ? ok('main\n') : ok(),
  )
  const lock = await acquireCheckoutLock({
    root,
    job: 'implementation',
    runId,
    git,
    ttlMs,
    waitMs: 0,
    now: clock.read,
  })
  expect(lock.acquired).toBe(true)
}

/** The commands that move HEAD, the index, a ref, or an external tracker. */
const WRITE_COMMANDS: ReadonlySet<string> = new Set([
  'switch',
  'branch',
  'worktree',
  'commit',
  'push',
  'mv',
  'apply',
])

function writtenCalls(stub: Stub): RecordedCall[] {
  return stub.calls.filter(
    (call) =>
      (WRITE_COMMANDS.has(call.args[0] ?? '') &&
        (call.args[0] !== 'worktree' || call.args[1] !== 'list')) ||
      (call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'create'),
  )
}

const EXEC = { agent: { session: { header: { cwd: '' } } } } as unknown as Parameters<
  ReturnType<typeof buildImplementationTool>['execute']
>[1]

async function writePlan(
  root: string,
  change: string,
  options: {
    readonly created?: string
    readonly files?: Readonly<Record<string, string>>
  } = {},
): Promise<void> {
  latestPlanRoots.set(change, root)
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
      // `openspec` runs through the platform invocation, so on Windows the
      // command is `cmd.exe` carrying the validator's line.
      if (command === 'openspec' || /cmd(?:\.exe)?$/iu.test(command)) {
        return args.join(' ').includes('bad-validate') ? failed('invalid spec') : ok()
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
    await bindCheckout(root)
    const past = NOW - 60_000
    await writeClaimRecord(root, {
      change: 'claimed',
      ref: 'refs/heads/automation/claim/claimed',
      sha: SHA,
      runId: 'other-run',
      attempt: 'claimed-attempt',
      acquiredAt: past,
      expiresAt: NOW + 600_000,
      refSha: SHA,
    })
    await writeClaimRecord(root, {
      change: 'expired',
      ref: 'refs/heads/automation/claim/expired',
      sha: SHA,
      runId: 'crashed-run',
      attempt: 'expired-attempt',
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
      clock: CLOCK,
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

  it('selects from a target tree whose archive holds more files than the active bound', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root)
    const files: Record<string, string> = {
      'proposal.md': 'Fixes #1\n',
      'design.md': '# Design\n',
      'tasks.md': '- [ ] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-01\n',
      'specs/core/spec.md': '# Spec\n',
    }
    // 2,700 retired changes are the repository's own tree; the bound must count
    // the active tree only, so one valid active change is still selected.
    const archived = Array.from(
      { length: 650 },
      (_, index) => `openspec/changes/archive/2026-01-01-old-${String(index)}/proposal.md`,
    )
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (command === 'git' && args[0] === 'ls-tree') {
        return ok(
          [...archived, ...Object.keys(files).map((name) => `openspec/changes/good/${name}`)].join(
            '\0',
          ),
        )
      }
      if (command === 'git' && args[0] === 'show') {
        const name = /^openspec\/changes\/good\/(.+)$/u.exec(args[1]?.split(':')[1] ?? '')?.[1]
        return ok(name === undefined ? '' : (files[name] ?? ''))
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return ok()
    })
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    const selection = (await tool.execute({ action: 'select', runId: 'run-1' }, EXEC)) as {
      candidates: Array<{ change: string }>
    }
    expect(selection.candidates.map((candidate) => candidate.change)).toEqual(['good'])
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
        clock: CLOCK,
      }),
    ).rejects.toThrow('acquire the checkout lock')
    expect(git.calls).toEqual([])
  })

  it('refuses to switch HEAD outside the bootstrap-recorded automation checkout', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root, join(dirname(root), 'demo-automation'))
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
        clock: CLOCK,
      }),
    ).rejects.toThrow('run the implementation job in the automation checkout')
    // The owner's main checkout is never switched: the check runs before HEAD.
    expect(git.calls.some((call) => call.args[0] === 'switch')).toBe(false)
  })

  it('defers label-driven issues awaiting apply while keeping a nightly-only plan eligible', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root)
    const files: Record<string, Record<string, string>> = {
      deferred: {
        'proposal.md': 'Fixes #7\n',
        'design.md': '# Design\n',
        'tasks.md': '- [ ] 1.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
      nightly: {
        'proposal.md': 'Fixes #8\n',
        'design.md': '# Design\n',
        'tasks.md': '- [ ] 1.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-02\n',
        'specs/other/spec.md': '# Spec\n',
      },
    }
    const paths = Object.entries(files).flatMap(([change, entries]) =>
      Object.keys(entries).map((name) => `openspec/changes/${change}/${name}`),
    )
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (command === 'git' && args[0] === 'ls-tree') return ok(paths.join('\0'))
      if (command === 'git' && args[0] === 'show') {
        const match = /^openspec\/changes\/([^/]+)\/(.+)$/u.exec(args[1]?.split(':')[1] ?? '')
        return ok(match?.[1] === undefined ? '' : (files[match[1]]?.[match[2] ?? ''] ?? ''))
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return ok()
    })
    await writeIssueBinding(root, {
      version: 1,
      repository: 'owner/name',
      issue: 7,
      checkout: root,
      taskId: 'task-7',
      sessionId: 'session-7',
      status: 'active',
      participation: 'label-driven',
      stage: 'propose',
      stageHistory: [
        {
          stage: 'propose',
          event: 'event-propose',
          status: 'completed',
          at: '2026-01-01T00:00:00.000Z',
        },
      ],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const selection = await selectEligibleChanges({
      root,
      config: configAt(root),
      git,
      gh: git,
      openspec: git,
      token: 'token',
      receipts: receiptApi(),
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(selection.candidates.map((candidate) => candidate.change)).toEqual(['nightly'])
    expect(selection.skipped).toContainEqual({
      change: 'deferred',
      reason: 'label-driven wait',
      detail: "issue #7 awaits the owner's explicit openspec-apply request",
    })
  })

  it('selects a label-driven issue once its bound owner apply request names the change', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root)
    const files = {
      deferred: {
        'proposal.md': 'Fixes #7\n',
        'design.md': '# Design\n',
        'tasks.md': '- [ ] 1.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    }
    const paths = Object.keys(files.deferred).map((name) => `openspec/changes/deferred/${name}`)
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (command === 'git' && args[0] === 'ls-tree') return ok(paths.join('\0'))
      if (command === 'git' && args[0] === 'show') {
        const match = /^openspec\/changes\/([^/]+)\/(.+)$/u.exec(args[1]?.split(':')[1] ?? '')
        return ok(
          match?.[1] === undefined
            ? ''
            : ((files as Record<string, Record<string, string>>)[match[1]]?.[match[2] ?? ''] ?? ''),
        )
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return ok()
    })
    await writeIssueBinding(root, {
      version: 1,
      repository: 'owner/name',
      issue: 7,
      checkout: root,
      taskId: 'task-7',
      sessionId: 'session-7',
      status: 'active',
      change: 'deferred',
      participation: 'label-driven',
      stage: 'propose',
      stageHistory: [
        {
          stage: 'propose',
          event: 'event-propose',
          status: 'completed',
          at: '2026-01-01T00:00:00.000Z',
          change: 'deferred',
        },
        {
          stage: 'apply',
          event: '21',
          status: 'requested',
          at: '2026-01-02T00:00:00.000Z',
          change: 'deferred',
        },
      ],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    })
    const selection = await selectEligibleChanges({
      root,
      config: configAt(root),
      git,
      gh: git,
      openspec: git,
      token: 'token',
      receipts: receiptApi(),
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(selection.candidates.map((candidate) => candidate.change)).toEqual(['deferred'])
  })

  it('starts direct openspec-apply without a merged proposal or prior receipt', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root)
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/direct-one\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      return ok()
    })
    const events = [
      [
        {
          id: 501,
          event: 'labeled',
          label: { name: 'openspec-apply' },
          actor: { login: 'owner' },
          created_at: '2026-12-12T00:00:00Z',
        },
      ],
    ]
    const gh = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'api') return ok(JSON.stringify(events))
      return ok('[]')
    })
    let receiptCalls = 0
    const receipts = receiptApi({
      verify: () => {
        receiptCalls += 1
        return Promise.resolve({ ok: false as const, reason: 'no receipt for direct entry' })
      },
    })
    const tool = implementationTool(root, { git, gh, openspec: git }, undefined, receipts)
    const result = (await tool.execute(
      {
        action: 'direct-apply',
        change: 'direct-one',
        issues: [7],
        runId: 'run-1',
      },
      EXEC,
    )) as {
      ok: boolean
      sha?: string
      events?: Record<string, string>
      reason?: string
    }
    expect(result).toMatchObject({ ok: true, sha: SHA, events: { '7': '501' } })
    expect(receiptCalls).toBe(0)
    const journal = await readJournal(root)
    expect(
      journal?.entries.some(
        (entry) =>
          entry.kind === 'reservation' &&
          entry.key.startsWith('direct/direct-one/') &&
          entry.data?.['kind'] === 'direct-entry',
      ),
    ).toBe(true)
    // A foreign label event authorizes no direct entry.
    const foreign = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'api') {
        return ok(
          JSON.stringify([
            [
              {
                id: 9,
                event: 'labeled',
                label: { name: 'openspec-apply' },
                actor: { login: 'stranger' },
                created_at: '2026-12-12T00:00:00Z',
              },
            ],
          ]),
        )
      }
      return ok('[]')
    })
    const denied = await startDirectImplementation({
      root,
      config: configAt(root),
      git,
      gh: foreign,
      token: 'token',
      runId: 'run-1',
      change: 'direct-two',
      issues: [8],
      now: () => NOW,
      clock: CLOCK,
    })
    expect(denied).toMatchObject({ ok: false })
    expect(denied.reason).toMatch(/no authenticated owner openspec-apply label event/u)
  })

  it('direct entry reads the complete issue discussion and prepares the dated plan branch and metadata', async () => {
    const root = await tempRoot()
    const workspace = join(dirname(root), `${basename(root)}-change-direct-plan`)
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root)
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const gitCalls: string[][] = []
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      gitCalls.push([...args])
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/direct-plan\n')
      }
      if (args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (args[0] === 'ls-tree') return ok('')
      if (args[0] === 'switch') return ok()
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'api' && args.join(' ').includes('/timeline')) {
        return ok(
          JSON.stringify([
            [
              {
                id: 501,
                event: 'labeled',
                label: { name: 'openspec-apply' },
                actor: { login: 'owner' },
                created_at: '2026-12-12T00:00:00Z',
              },
            ],
          ]),
        )
      }
      if (command === 'gh' && args[0] === 'api' && args.join(' ').includes('/comments')) {
        return ok(
          JSON.stringify([
            [{ id: 1, user: { login: 'owner' }, body: 'first discussion page' }],
            [
              {
                id: 2,
                user: { login: 'app/dsh-agent' },
                body: 'second page exploration report',
              },
            ],
          ]),
        )
      }
      return ok('[]')
    })
    const result = (await startDirectImplementation({
      root,
      config: configAt(root),
      git,
      gh,
      token: 'token',
      runId: 'run-1',
      change: 'direct-plan',
      issues: [7],
      now: () => NOW,
      clock: CLOCK,
    })) as {
      ok: boolean
      branch?: string
      discussions?: Record<string, Array<{ body: string }>>
    }
    expect(result.ok).toBe(true)
    expect(result.branch).toBe('automation/impl/direct-plan')
    expect(result.discussions?.['7']?.map((comment) => comment.body)).toEqual([
      'first discussion page',
      'second page exploration report',
    ])
    expect(
      gitCalls.some(
        (args) =>
          args[0] === 'worktree' &&
          args.includes('automation/impl/direct-plan') &&
          args.includes(workspace),
      ),
    ).toBe(true)
    expect(gitCalls.some((args) => args[0] === 'switch')).toBe(false)
    expect(
      await readFile(
        join(workspace, 'openspec', 'changes', 'direct-plan', '.openspec.yaml'),
        'utf8',
      ),
    ).toBe('schema: spec-driven\ncreated: 2026-12-12\n')
    expect(
      await readFile(join(workspace, 'openspec', 'changes', 'direct-plan', 'proposal.md'), 'utf8'),
    ).toContain('Fixes #7')
    await expect(access(join(root, 'openspec', 'changes', 'direct-plan'))).rejects.toThrow()
  })

  it('direct entry recovers existing work without overwriting the plan, metadata, or fabricating earlier stages', async () => {
    const root = await tempRoot()
    const workspace = join(dirname(root), `${basename(root)}-change-existing-direct`)
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root)
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const changeDirectory = join(workspace, 'openspec', 'changes', 'existing-direct')
    await mkdir(changeDirectory, { recursive: true })
    await writeFile(join(changeDirectory, 'proposal.md'), '# Existing plan\nFixes #7\n', 'utf8')
    await writeFile(
      join(changeDirectory, '.openspec.yaml'),
      'schema: spec-driven\ncreated: 2025-01-01\nowner: keep-me\n',
      'utf8',
    )
    const gitCalls: string[][] = []
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      gitCalls.push([...args])
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === '--verify') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/existing-direct\n')
      }
      if (args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (args[0] === 'ls-tree') return ok('')
      if (args[0] === 'switch') return ok()
      if (args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          `worktree ${root}\nbranch refs/heads/main\n\nworktree ${workspace}\nbranch refs/heads/automation/impl/existing-direct\n\n`,
        )
      }
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'api' && args.join(' ').includes('/timeline')) {
        return ok(
          JSON.stringify([
            [
              {
                id: 501,
                event: 'labeled',
                label: { name: 'openspec-apply' },
                actor: { login: 'owner' },
                created_at: '2026-12-12T00:00:00Z',
              },
            ],
          ]),
        )
      }
      if (command === 'gh' && args[0] === 'api') return ok(JSON.stringify([[]]))
      return ok('[]')
    })
    const result = await startDirectImplementation({
      root,
      config: configAt(root),
      git,
      gh,
      token: 'token',
      runId: 'run-1',
      change: 'existing-direct',
      issues: [7],
      now: () => NOW,
      clock: CLOCK,
    })
    expect(result).toMatchObject({ ok: true, branch: 'automation/impl/existing-direct' })
    const switches = gitCalls.filter((args) => args[0] === 'switch')
    expect(switches).toEqual([])
    expect(await readFile(join(changeDirectory, 'proposal.md'), 'utf8')).toBe(
      '# Existing plan\nFixes #7\n',
    )
    expect(await readFile(join(changeDirectory, '.openspec.yaml'), 'utf8')).toContain(
      'owner: keep-me',
    )
    const journal = await readJournal(root)
    expect((journal?.entries ?? []).map((entry) => `${entry.kind}:${entry.phase}`)).toEqual([
      'reservation:confirmed',
    ])
  })

  it('prepares direct plans in dedicated worktrees across a lock release and unbroken root selection', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root)
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const calls: string[][] = []
    const worktrees = new Map<string, string>([[root, 'main']])
    const branches = new Map<string, string>()
    const runner: CommandRunner = {
      async run(command, args, options) {
        calls.push([...args])
        if (command === 'openspec') return ok()
        if (command !== 'git') return ok('[]')
        const cwd = options?.cwd ?? root
        const branch = worktrees.get(cwd) ?? 'main'
        if (args[0] === 'fetch') return ok()
        if (args[0] === 'remote' && args[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (args[0] === 'worktree' && args[1] === 'list') {
          return ok(
            [...worktrees.entries()]
              .map(([path, name]) =>
                name === 'HEAD'
                  ? `worktree ${path}\ndetached\n\n`
                  : `worktree ${path}\nbranch refs/heads/${name}\n\n`,
              )
              .join(''),
          )
        }
        if (args[0] === 'worktree' && args[1] === 'add') {
          if (args[2] === '-b') {
            const name = args[3] ?? ''
            const path = args[4] ?? ''
            worktrees.set(path, name)
            branches.set(name, args[5] ?? SHA)
            return ok()
          }
          const path = args[2] ?? ''
          const name = args[3] ?? ''
          worktrees.set(path, name)
          return ok()
        }
        if (args[0] === 'rev-parse') {
          if (args[1] === '--verify') {
            const ref = (args[args.length - 1] ?? '').replace(/^refs\/heads\//u, '')
            return branches.has(ref) ? ok(`${branches.get(ref) ?? SHA}\n`) : failed()
          }
          if (args[1] === '--abbrev-ref') return ok(`${branch}\n`)
          if (args[1] === 'HEAD') {
            return ok(`${branch === 'HEAD' ? SHA : (branches.get(branch) ?? SHA)}\n`)
          }
          if (args[1] === 'origin/main') return ok(`${SHA}\n`)
          return ok(`${SHA}\n`)
        }
        if (args[0] === 'switch') {
          if (args.includes('--detach')) worktrees.set(cwd, 'HEAD')
          return ok()
        }
        if (args[0] === 'ls-tree' || args[0] === 'status') return ok('')
        if (args[0] === 'merge-base') return ok()
        return ok()
      },
    }
    const gh = new Stub((command, args) => {
      if (command !== 'gh') return ok('[]')
      if (args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (args[0] === 'api') {
        if (args.join(' ').includes('/timeline')) {
          const issue = /issues\/(\d+)\/timeline/u.exec(args.join(' '))?.[1] ?? '7'
          return ok(
            JSON.stringify([
              [
                {
                  id: 500 + Number(issue),
                  event: 'labeled',
                  label: { name: 'openspec-apply' },
                  actor: { login: 'owner' },
                  created_at: '2026-12-12T00:00:00Z',
                },
              ],
            ]),
          )
        }
        if (args.join(' ').includes('/comments')) return ok(JSON.stringify([[]]))
        return ok('[]')
      }
      return ok('[]')
    })
    const first = await startDirectImplementation({
      root,
      config: configAt(root),
      git: runner,
      gh,
      token: 'token',
      runId: 'run-1',
      change: 'first',
      issues: [7],
      now: () => NOW,
      clock: CLOCK,
    })
    expect(first).toMatchObject({ ok: true, branch: 'automation/impl/first' })
    const firstWorkspace = changeWorkspacePath(root, 'first')
    expect(worktrees.get(root)).toBe('main')
    expect(worktrees.get(firstWorkspace)).toBe('automation/impl/first')
    expect(
      await readFile(join(firstWorkspace, 'openspec', 'changes', 'first', 'proposal.md'), 'utf8'),
    ).toContain('Fixes #7')
    const lock = await readCheckoutLock(root)
    await releaseCheckoutLock(root, 'run-1', 'implementation', lock?.attempt ?? '')
    await acquireRunLock(root, 'run-1')
    const selection = await selectEligibleChanges({
      root,
      config: configAt(root),
      git: runner,
      gh,
      openspec: runner,
      token: 'token',
      receipts: receiptApi(),
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(selection.candidates).toEqual([])
    expect(worktrees.get(root)).toBe('HEAD')
    const second = await startDirectImplementation({
      root,
      config: configAt(root),
      git: runner,
      gh,
      token: 'token',
      runId: 'run-1',
      change: 'second',
      issues: [8],
      now: () => NOW,
      clock: CLOCK,
    })
    expect(second).toMatchObject({ ok: true, branch: 'automation/impl/second' })
    const secondWorkspace = changeWorkspacePath(root, 'second')
    expect(worktrees.get(secondWorkspace)).toBe('automation/impl/second')
    expect(
      await readFile(join(secondWorkspace, 'openspec', 'changes', 'second', 'proposal.md'), 'utf8'),
    ).toContain('Fixes #8')
    expect(
      await readFile(join(firstWorkspace, 'openspec', 'changes', 'first', 'proposal.md'), 'utf8'),
    ).toContain('Fixes #7')
    await expect(access(join(root, 'openspec', 'changes', 'first'))).rejects.toThrow()
    expect(
      calls.filter((args) => args[0] === 'switch').every((args) => args.includes('--detach')),
    ).toBe(true)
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
  it('splits shared packages and capabilities while ignoring the legacy change cap', () => {
    const plan = composeBatches(
      [
        candidate('a', '2025-12-01', ['alpha'], ['core'], ['one', 'two']),
        candidate('b', '2025-12-02', ['alpha'], [], ['one']),
        candidate('c', '2025-12-03', ['beta'], [], ['one']),
        candidate('d', '2025-12-04', ['gamma'], [], ['one']),
      ],
      { changeCap: 2, laneCap: 4 },
    )
    expect(plan.batch.map((entry) => entry.change)).toEqual(['a', 'c', 'd'])
    expect(plan.waiting.map((entry) => entry.change)).toEqual(['b'])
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

  it('starts a wide change and groups its lanes by the lane cap', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root)
    const change = 'wide'
    const files: Record<string, string> = {
      'proposal.md': 'Fixes #1\n',
      'design.md': '# Design\n',
      'tasks.md': `${Array.from(
        { length: 5 },
        (_, index) => `## ${String(index + 1)}. Lane\n- [ ] ${String(index + 1)}.1 Task`,
      ).join('\n\n')}\n`,
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2025-12-01\n',
      'specs/core/spec.md': '# Spec\n',
    }
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (command === 'git' && args[0] === 'ls-tree') {
        return ok(
          Object.keys(files)
            .map((name) => `openspec/changes/${change}/${name}`)
            .join('\0'),
        )
      }
      if (command === 'git' && args[0] === 'show') {
        const name = new RegExp(`^openspec/changes/${change}/(.+)$`, 'u').exec(
          args[1]?.split(':')[1] ?? '',
        )?.[1]
        return ok(name === undefined ? '' : (files[name] ?? ''))
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return ok()
    })
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    const planned = (await tool.execute({ action: 'plan', runId: 'run-1' }, EXEC)) as {
      batch: Array<{ change: string }>
      waiting: Array<{ change: string }>
    }
    expect(planned.batch.map((entry) => entry.change)).toEqual([change])
    expect(planned.waiting).toEqual([])
    expect(
      (await import('../src/host/implementation.ts')).laneGroups([
        '1. Lane',
        '2. Lane',
        '3. Lane',
        '4. Lane',
        '5. Lane',
        '6. Lane',
      ]),
    ).toEqual([
      ['1. Lane', '2. Lane', '3. Lane', '4. Lane'],
      ['5. Lane', '6. Lane'],
    ])
  })
})

// ---------------------------------------------------------------------------
// 8.3 Lane dispatch and review waits
// ---------------------------------------------------------------------------

describe('lane dispatch and review waits', () => {
  it('creates one worktree per lane with one tagged worker and one review start each', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await claimChange(root, 'auth', SHA)
    await writePlan(root, 'auth', {
      files: {
        'proposal.md': 'Fixes #1\n',
        'design.md': '# Design\n',
        'tasks.md': '## Runtime\n- [ ] 1.1 Task\n\n## Tests\n- [ ] 2.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    await selectForDispatch(root, 'auth', SHA)
    const lanes = await dispatchLanes({
      root,
      change: 'auth',
      git,
      sha: SHA,
      lanes: ['Runtime', 'Tests'],
      runId: 'run-1',
      receipts: receiptApi(),
      now: NOW,
      clock: CLOCK,
    })
    expect(lanes).toHaveLength(2)
    expect(lanes.map((lane) => lane.tag)).toEqual(['auth#1', 'auth#2'])
    expect(new Set(lanes.map((lane) => lane.worktree)).size).toBe(2)
    expect(
      git.calls.filter((call) => call.args[0] === 'worktree' && call.args[1] === 'add'),
    ).toHaveLength(3)
    expect(
      git.calls.filter((call) => call.args[0] === 'worktree' && call.args[1] === 'list'),
    ).not.toHaveLength(0)
    const addedBranches = git.calls
      .filter((call) => call.args[0] === 'worktree' && call.args[1] === 'add')
      .map((call) =>
        call.args.includes('-b') ? call.args[call.args.indexOf('-b') + 1] : call.args[3],
      )
    expect(addedBranches).toEqual([
      'automation/impl/auth',
      'automation/impl/auth-lane-1',
      'automation/impl/auth-lane-2',
    ])
    expect(lanes[0]?.branch).toBe('automation/impl/auth-lane-1')
    // The branch is created at the verified target commit, never a re-read.
    expect(
      git.calls.some((call) => call.args.join(' ') === `branch automation/impl/auth ${SHA}`),
    ).toBe(true)
    expect(laneReviewStarts('auth', ['Runtime', 'Tests'])).toEqual([
      { change: 'auth', definition: 'task-review', section: 'Runtime' },
      { change: 'auth', definition: 'task-review', section: 'Tests' },
    ])
  })

  it('resumes a partial multi-lane dispatch without duplicating worktrees or assignments', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await claimChange(root, 'auth', SHA)
    await writePlan(root, 'auth', {
      files: {
        'proposal.md': 'Fixes #1\n',
        'design.md': '# Design\n',
        'tasks.md': '## Runtime\n- [ ] 1.1 Task\n\n## Tests\n- [ ] 2.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    let phase = 1
    let implementationWorktree = false
    const implementationPath = join(dirname(root), `${basename(root)}-change-auth`)
    const worktreeAdds: string[] = []
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === '-C') {
        if (args.includes('--abbrev-ref')) return ok('automation/impl/auth-lane-1\n')
        return ok(`${SHA}\n`)
      }
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          implementationWorktree
            ? `worktree ${root}\nbranch refs/heads/main\n\nworktree ${implementationPath}\nbranch refs/heads/automation/impl/auth\n\n`
            : `worktree ${root}\nbranch refs/heads/main\n\n`,
        )
      }
      if (args[0] === 'worktree' && args[1] === 'add') {
        const laneBranchName = args[3] ?? ''
        if (args[2] === '-b') {
          if (laneBranchName.endsWith('lane-2') && phase === 1) return failed('interrupted')
          worktreeAdds.push(laneBranchName)
          return ok()
        }
        if (laneBranchName === 'automation/impl/auth') implementationWorktree = true
        worktreeAdds.push(args[3] ?? '')
        return ok()
      }
      if (args[0] === 'rev-parse' && args[1] === '--verify' && args[2] === '--quiet') {
        const ref = args[3] ?? ''
        if (ref.includes('lane-1')) return phase === 1 ? failed() : ok(`${SHA}\n`)
        if (ref.includes('lane-2')) return failed()
        if (ref === 'automation/impl/auth') return phase === 1 ? failed() : ok(`${SHA}\n`)
        return failed()
      }
      if (args[0] === 'rev-parse' && args[1] === '--verify') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (args[0] === 'merge-base') return ok()
      return ok()
    })
    await selectForDispatch(root, 'auth', SHA)
    const dispatch = () =>
      dispatchLanes({
        root,
        change: 'auth',
        git,
        sha: SHA,
        lanes: ['Runtime', 'Tests'],
        runId: 'run-1',
        receipts: receiptApi(),
        now: NOW,
        clock: CLOCK,
      })
    await expect(dispatch()).rejects.toThrow(/could not be created: interrupted/u)
    expect(worktreeAdds).toEqual(['automation/impl/auth', 'automation/impl/auth-lane-1'])
    // The first lane's worktree exists with its branch at the recorded head.
    const lane1 = join(dirname(root), `${basename(root)}-lane-auth-1`)
    await mkdir(lane1, { recursive: true })
    cleanups.push(async () => {
      await rm(lane1, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    phase = 2
    const lanes = await dispatch()
    expect(lanes.map((lane) => lane.tag)).toEqual(['auth#1', 'auth#2'])
    expect(lanes.map((lane) => lane.worker)).toEqual(['lane-auth-1', 'lane-auth-2'])
    // Lane 1 was reconciled in place; lane 2 was created once on the retry.
    expect(worktreeAdds).toEqual([
      'automation/impl/auth',
      'automation/impl/auth-lane-1',
      'automation/impl/auth-lane-2',
    ])
    const assignment = JSON.parse(
      await readFile(join(root, '.dsh', 'backlog', 'implementation', 'auth.json'), 'utf8'),
    ) as { lanes: Array<{ tag: string }>; assignments: Array<{ lane: number }> }
    expect(assignment.lanes.map((lane) => lane.tag)).toEqual(['auth#1', 'auth#2'])
    expect(assignment.assignments.map((entry) => entry.lane)).toEqual([1, 2])
    const journal = await readJournal(root)
    const assignments = (journal?.entries ?? []).filter((entry) => entry.kind === 'assignment')
    expect(assignments.filter((entry) => entry.data?.['section'] === 1)).toHaveLength(1)
    expect(assignments.filter((entry) => entry.data?.['section'] === 2)).toHaveLength(1)
    expect(assignments.map((entry) => entry.data?.['worker'])).toEqual([
      'lane-auth-1',
      'lane-auth-2',
    ])
    expect(assignments.map((entry) => entry.data?.['branch'])).toEqual([
      'automation/impl/auth-lane-1',
      'automation/impl/auth-lane-2',
    ])
  })

  it('refuses a dispatch whose target moved or whose claim names another commit', async () => {
    const root = await tempRoot()
    await claimChange(root, 'auth', SHA)
    const moved = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${H2}\n`)
      return ok()
    })
    await expect(
      dispatchLanes({
        root,
        change: 'auth',
        git: moved,
        sha: SHA,
        lanes: ['Runtime'],
        runId: 'run-1',
        receipts: receiptApi(),
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('re-select before dispatch')
    expect(moved.calls.some((call) => call.args[0] === 'branch')).toBe(false)

    const unclaimedRoot = await tempRoot()
    const atSha = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok(`${SHA}\n`) : ok(),
    )
    await expect(
      dispatchLanes({
        root: unclaimedRoot,
        change: 'auth',
        git: atSha,
        sha: SHA,
        lanes: ['Runtime'],
        runId: 'run-1',
        receipts: receiptApi(),
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('backlog_claim before dispatch')
  })

  it("refuses a dispatch without this run's live confirmed claim", async () => {
    function target(): Stub {
      return new Stub((command, args) => {
        if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
        if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
        return ok()
      })
    }
    async function claimed(record: {
      readonly runId: string
      readonly expiresAt: number
      readonly refSha?: string
    }): Promise<string> {
      const root = await tempRoot()
      await writeClaimRecord(root, {
        change: 'auth',
        ref: 'refs/heads/automation/claim/auth',
        sha: SHA,
        runId: record.runId,
        attempt: 'auth-attempt',
        acquiredAt: NOW - 60_000,
        expiresAt: record.expiresAt,
        ...(record.refSha === undefined ? {} : { refSha: record.refSha }),
      })
      return root
    }

    const held = target()
    await expect(
      dispatchLanes({
        root: await claimed({ runId: 'other-run', expiresAt: NOW + 600_000, refSha: SHA }),
        change: 'auth',
        git: held,
        sha: SHA,
        lanes: ['Runtime'],
        runId: 'run-1',
        receipts: receiptApi(),
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('held by run "other-run"')
    expect(
      held.calls.some((call) => call.args[0] === 'branch' || call.args[0] === 'worktree'),
    ).toBe(false)

    const expired = target()
    await expect(
      dispatchLanes({
        root: await claimed({ runId: 'run-1', expiresAt: NOW - 1, refSha: SHA }),
        change: 'auth',
        git: expired,
        sha: SHA,
        lanes: ['Runtime'],
        runId: 'run-1',
        receipts: receiptApi(),
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('expired')
    expect(
      expired.calls.some((call) => call.args[0] === 'branch' || call.args[0] === 'worktree'),
    ).toBe(false)

    const unconfirmed = target()
    await expect(
      dispatchLanes({
        root: await claimed({ runId: 'run-1', expiresAt: NOW + 600_000 }),
        change: 'auth',
        git: unconfirmed,
        sha: SHA,
        lanes: ['Runtime'],
        runId: 'run-1',
        receipts: receiptApi(),
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('no confirmed ref')
    expect(
      unconfirmed.calls.some((call) => call.args[0] === 'branch' || call.args[0] === 'worktree'),
    ).toBe(false)

    // The tool must carry the run that owns the claim; dispatch never infers one.
    const tool = implementationTool(
      await claimed({
        runId: 'run-1',
        expiresAt: NOW + 600_000,
        refSha: SHA,
      }),
      { git: target(), gh: target(), openspec: target() },
    )
    await expect(
      tool.execute({ action: 'dispatch', change: 'auth', sha: SHA, lanes: ['Runtime'] }, EXEC),
    ).rejects.toThrow('runId')
  })

  it('refuses an existing implementation branch that does not descend from the selected commit', async () => {
    const root = await tempRoot()
    await claimChange(root, 'auth', SHA)
    await writePlan(root, 'auth', {
      files: {
        'proposal.md': 'Fixes #1\n',
        'design.md': '# Design\n',
        'tasks.md': '## Runtime\n- [ ] 1.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    const git = new Stub((command, args) => {
      if (
        command === 'git' &&
        args[0] === 'rev-parse' &&
        args[1] === '--verify' &&
        args[2] === '--quiet'
      ) {
        return ok(`${H2}\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify')
        return ok(`${H2}\n`)
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (command === 'git' && args[0] === 'merge-base') return failed('not an ancestor')
      return ok()
    })
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    await selectForDispatch(root, 'auth', SHA)
    await expect(
      tool.execute(
        { action: 'dispatch', change: 'auth', sha: SHA, lanes: ['Runtime'], runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('does not contain the selected commit')
    expect(git.calls.some((call) => call.args[0] === 'worktree')).toBe(false)
  })

  it('keeps the tasks.md heading position in the tag when an earlier section is checked', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await claimChange(root, 'auth', SHA)
    await writePlan(root, 'auth', {
      files: {
        'proposal.md': 'Fixes #1\n',
        'design.md': '# Design\n',
        'tasks.md':
          '## 1. First\n- [x] 1.1 Done\n\n## 2. Two\n- [ ] 2.1 Task\n\n## 3. Three\n- [ ] 3.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    await selectForDispatch(root, 'auth', SHA)
    const dispatched = (await tool.execute(
      {
        action: 'dispatch',
        change: 'auth',
        sha: SHA,
        lanes: ['2. Two', '3. Three'],
        runId: 'run-1',
      },
      EXEC,
    )) as { lanes: Array<{ tag: string; branch: string }> }
    // The tag names the heading position the workflows resolver reads, not the
    // dispatch list index: section 2 must not become #1.
    expect(dispatched.lanes.map((lane) => lane.tag)).toEqual(['auth#2', 'auth#3'])
    expect(dispatched.lanes.map((lane) => lane.branch)).toEqual([
      'automation/impl/auth-lane-2',
      'automation/impl/auth-lane-3',
    ])
  })

  it('refuses a dispatch the selection excluded or whose receipt expired after it', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await bindCheckout(root)
    const files: Record<string, string> = {
      'proposal.md': 'Fixes #7\n',
      'design.md': '# Design\n',
      'tasks.md': '## Runtime\n- [ ] 1.1 Task\n',
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
      'specs/core/spec.md': '# Spec\n',
    }
    await writePlan(root, 'auth', { files })
    let receiptOk = false
    const git = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (command === 'openspec' || /cmd(?:\.exe)?$/iu.test(command)) return ok()
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (command === 'git' && args[0] === 'ls-tree') {
        return ok(
          Object.keys(files)
            .map((name) => `openspec/changes/auth/${name}`)
            .join('\0'),
        )
      }
      if (command === 'git' && args[0] === 'show') {
        const name = /^openspec\/changes\/auth\/(.+)$/u.exec(args[1]?.split(':')[1] ?? '')?.[1]
        return ok(name === undefined ? '' : (files[name] ?? ''))
      }
      return ok()
    })
    const tool = implementationTool(
      root,
      { git, gh: git, openspec: git },
      undefined,
      receiptApi({
        verify: () =>
          Promise.resolve(
            receiptOk
              ? { ok: true as const, digest: 'a'.repeat(64), kind: 'adoption' }
              : { ok: false as const, reason: 'the receipt expired' },
          ),
      }),
    )
    // The selection excluded the change for its failed receipt: dispatch never
    // invents the selection the plan refused.
    const selection = (await tool.execute({ action: 'select', runId: 'run-1' }, EXEC)) as {
      candidates: Array<{ change: string }>
      skipped: Array<{ change: string; reason: string }>
    }
    expect(selection.candidates).toEqual([])
    expect(selection.skipped.find((entry) => entry.change === 'auth')?.reason).toBe('receipt')
    await claimChange(root, 'auth', SHA)
    await expect(
      tool.execute(
        { action: 'dispatch', change: 'auth', sha: SHA, runId: 'run-1', lanes: [] },
        EXEC,
      ),
    ).rejects.toThrow('confirmed selection')
    expect(git.calls.some((call) => call.args[0] === 'worktree' || call.args[0] === 'branch')).toBe(
      false,
    )

    // The receipt passed the selection and expired before dispatch: the branch
    // and worktrees are created only for a revision the engine still signs.
    await clearChangeClaim(root, 'auth')
    receiptOk = true
    const selected = (await tool.execute({ action: 'select', runId: 'run-1' }, EXEC)) as {
      candidates: Array<{ change: string }>
    }
    expect(selected.candidates.map((candidate) => candidate.change)).toEqual(['auth'])
    await claimChange(root, 'auth', SHA)
    receiptOk = false
    await expect(
      tool.execute(
        { action: 'dispatch', change: 'auth', sha: SHA, runId: 'run-1', lanes: [] },
        EXEC,
      ),
    ).rejects.toThrow('no longer passes')
    expect(git.calls.some((call) => call.args[0] === 'worktree' || call.args[0] === 'branch')).toBe(
      false,
    )
  })

  it('reads each started lane verdict from its own worktree and never invents one', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await claimChange(root, 'auth', SHA)
    await writePlan(root, 'auth', {
      files: {
        'proposal.md': 'Fixes #1\n',
        'design.md': '# Design\n',
        'tasks.md': '## Runtime\n- [ ] 1.1 Task\n\n## Tests\n- [ ] 2.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    await selectForDispatch(root, 'auth', SHA)
    await dispatchLanes({
      root,
      change: 'auth',
      git,
      sha: SHA,
      lanes: ['Runtime', 'Tests'],
      runId: 'run-1',
      receipts: receiptApi(),
      now: NOW,
      clock: CLOCK,
    })
    await seedAssignmentRuns(root)
    const gate = laneStatusApi({
      1: { Runtime: 'PASS' },
      2: { Tests: 'FINDINGS' },
    })
    expect(await laneReviews({ root, change: 'auth', reviews: gate })).toEqual([
      { change: 'auth', unit: 'Runtime', verdict: 'PASS' },
      { change: 'auth', unit: 'Tests', verdict: 'FINDINGS' },
    ])
    // A lane whose unit never settled is pending, never a pass.
    expect(await laneReviews({ root, change: 'auth', reviews: laneStatusApi({}) })).toEqual([
      { change: 'auth', unit: 'Runtime', verdict: 'PENDING' },
      { change: 'auth', unit: 'Tests', verdict: 'PENDING' },
    ])
  })

  it('waits on two independent changes with separate review results while the checkout lock stays free', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const changes = [
      { change: 'first', issue: 7, verdict: 'PASS' as const },
      { change: 'second', issue: 8, verdict: 'FINDINGS' as const },
    ]
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    for (const change of changes) {
      await claimChange(root, change.change, SHA)
      await writePlan(root, change.change, {
        files: {
          'proposal.md': `Fixes #${String(change.issue)}\n`,
          'design.md': '# Design\n',
          'tasks.md': '## Work\n- [ ] 1.1 Task\n',
          '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
          'specs/core/spec.md': '# Spec\n',
        },
      })
      await selectForDispatch(root, change.change, SHA)
      await dispatchLanes({
        root,
        change: change.change,
        git,
        sha: SHA,
        lanes: ['Work'],
        runId: 'run-1',
        receipts: receiptApi(),
        now: NOW,
        clock: CLOCK,
      })
      await seedAssignmentRuns(root, change.change)
      const workspace = changeWorkspacePath(root, change.change)
      const laneWorkspace = join(dirname(root), `${basename(root)}-lane-${change.change}-1`)
      cleanups.push(async () => {
        await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
        await rm(laneWorkspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
      })
    }
    const seen: Array<{ change: string; worktree: string }> = []
    const reviews: ReviewStatusApi = {
      summaries: () => Promise.resolve({}),
      assignmentStatus: (workspace, request) => {
        seen.push({ change: request.change, worktree: workspace })
        const verdict = changes.find((entry) => entry.change === request.change)?.verdict
        return Promise.resolve({
          status: verdict === 'PASS' ? ('current-pass' as const) : ('current-findings' as const),
          current: verdict === 'PASS',
          kind: request.kind,
          change: request.change,
          worktree: workspace,
          checkedTaskIds: request.assignedTaskIds ?? [],
          ...(request.runId === undefined ? {} : { runId: request.runId }),
          reason: 'independent change review result',
        })
      },
    }
    const lock = await readCheckoutLock(root)
    await releaseCheckoutLock(root, 'run-1', 'implementation', lock?.attempt ?? '')
    const otherGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('main\n') : ok(),
    )
    const other = await acquireCheckoutLock({
      root,
      job: 'implementation',
      runId: 'run-2',
      git: otherGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    expect(other.acquired).toBe(true)
    const tool = implementationTool(root, { git, gh: git, openspec: git }, reviews)
    const [first, second] = (await Promise.all([
      tool.execute({ action: 'status', change: 'first' }, EXEC),
      tool.execute({ action: 'status', change: 'second' }, EXEC),
    ])) as Array<{
      reviews: Array<{ change: string; unit: string; verdict: string }>
      advance: { done: boolean; stop?: { unit: string; verdict: string } }
    }>
    expect(first?.reviews).toEqual([{ change: 'first', unit: 'Work', verdict: 'PASS' }])
    expect(first?.advance).toMatchObject({ done: true })
    expect(second?.reviews).toEqual([{ change: 'second', unit: 'Work', verdict: 'FINDINGS' }])
    expect(second?.advance).toMatchObject({
      done: false,
      stop: { unit: 'Work', verdict: 'FINDINGS' },
    })
    const firstWorktree = seen.find((entry) => entry.change === 'first')?.worktree
    const secondWorktree = seen.find((entry) => entry.change === 'second')?.worktree
    expect(firstWorktree).toBeDefined()
    expect(secondWorktree).toBeDefined()
    expect(firstWorktree).not.toBe(secondWorktree)
    expect(firstWorktree).not.toBe(root)
    expect(secondWorktree).not.toBe(root)
    expect(await readCheckoutLock(root)).toMatchObject({ runId: 'run-2' })
    const held = await readCheckoutLock(root)
    await releaseCheckoutLock(root, 'run-2', 'implementation', held?.attempt ?? '')
    expect(await readCheckoutLock(root)).toBeUndefined()
  })

  it('waits on pending lanes and stops on FINDINGS or ERROR', () => {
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
    expect(
      advanceLanes([
        { change: 'auth', unit: 'Runtime', verdict: 'PASS' },
        { change: 'auth', unit: 'Tests', verdict: 'ERROR' },
      ]),
    ).toMatchObject({ done: false, stop: { unit: 'Tests', verdict: 'ERROR' } })
    expect(advanceLanes([{ change: 'auth', unit: 'Runtime', verdict: 'PASS' }]).done).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 8.4 Implementation pull request
// ---------------------------------------------------------------------------

/** One workspace with the change claimed and its lanes dispatched at `sha`. */
async function seedAssignmentRuns(
  root: string,
  change = 'auth',
  runIds?: Readonly<Record<number, string>>,
): Promise<void> {
  const file = join(root, '.dsh', 'backlog', 'implementation', `${change}.json`)
  const assignment = JSON.parse(await readFile(file, 'utf8')) as {
    assignments: Array<{ lane: number; key: string }>
    lanes: Array<{
      lane: number
      title: string
      kind?: string
      taskId?: string
      worktree: string
    }>
  }
  const journal = await readJournal(root)
  for (const lane of assignment.lanes) {
    const bound = assignment.assignments.find((entry) => entry.lane === lane.lane)
    const fact = (journal?.entries ?? [])
      .filter((entry) => entry.kind === 'assignment' && entry.key === bound?.key)
      .sort((left, right) => right.seq - left.seq)[0]
    const data = fact?.data ?? {}
    const id = runIds?.[lane.lane] ?? `run-seed-${String(lane.lane).padStart(8, '0')}`
    const context =
      lane.kind === 'task' && typeof lane.taskId === 'string'
        ? { name: change, taskId: lane.taskId }
        : {
            name: change,
            section: typeof data['sectionKey'] === 'string' ? data['sectionKey'] : lane.title,
          }
    const createdAt = Date.parse(fact?.at ?? new Date().toISOString()) + 1
    const runs = join(lane.worktree, '.dsh', 'workflows', 'runs')
    await mkdir(runs, { recursive: true })
    await writeFile(
      join(runs, `${id}.json`),
      JSON.stringify({
        id,
        createdAt,
        definition: { id: 'task-review' },
        context,
      }),
      'utf8',
    )
  }
}

/** One workspace with the change claimed and its lanes dispatched at `sha`. */
async function dispatchedWorkspace(tasks: string): Promise<string> {
  const root = await tempRoot()
  await writePlan(root, 'auth', {
    created: '2026-01-01',
    files: {
      'proposal.md': 'Fixes #7\n',
      'design.md': '# Design\n',
      'tasks.md': tasks,
      '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
      'specs/core/spec.md': '# Spec\n',
      'reviews/1.json': '{"verdict":"PASS"}\n',
    },
  })
  await writeFile(join(root, 'package.json'), '{"version":"6.1.0"}\n', 'utf8')
  await acquireRunLock(root, 'run-1')
  await claimChange(root, 'auth', SHA)
  const git = new Stub((command, args) => {
    if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
    if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
    return ok()
  })
  await selectForDispatch(root, 'auth', SHA)
  await dispatchLanes({
    root,
    change: 'auth',
    git,
    sha: SHA,
    lanes: [],
    runId: 'run-1',
    receipts: receiptApi(),
    now: NOW,
    clock: CLOCK,
  })
  await seedAssignmentRuns(root)
  const workspace = changeWorkspacePath(root)
  await mkdir(workspace, { recursive: true })
  await cp(
    join(root, 'openspec', 'changes', 'auth'),
    join(workspace, 'openspec', 'changes', 'auth'),
    {
      recursive: true,
      force: true,
    },
  )
  await cp(join(root, 'package.json'), join(workspace, 'package.json'), { force: true })
  await writeIdentity(root, {
    appLogin: 'dsh-agent[bot]',
    ownerLogin: 'owner',
    monitorLogin: 'dsh-agent[bot]',
  })
  return root
}

/** The dispatched workspace with its one task checked and reviewed. */
async function implementationWorkspace(): Promise<string> {
  const root = await dispatchedWorkspace('- [ ] 1.1 Task\n')
  await writeFile(join(root, 'openspec', 'changes', 'auth', 'tasks.md'), '- [x] 1.1 Task\n', 'utf8')
  await writeFile(
    join(changeWorkspacePath(root), 'openspec', 'changes', 'auth', 'tasks.md'),
    '- [x] 1.1 Task\n',
    'utf8',
  )
  return root
}

function pullRequestStub(
  overrides: { readonly body?: string; readonly remote?: string; readonly author?: string } = {},
): Stub {
  return new Stub((command, args) => {
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
      return ok(
        `worktree ${changeWorkspacePath(latestTempRoot)}\nbranch refs/heads/automation/impl/auth\n\n`,
      )
    }
    if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
      return ok('automation/impl/auth\n')
    }
    if (command === 'git' && args[0] === 'rev-parse') return ok(`${H2}\n`)
    if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
      return ok(overrides.remote ?? 'git@github.com:owner/repo.git\n')
    }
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
          headRefOid: H2,
          body: overrides.body ?? 'Refs #7',
          state: 'OPEN',
          url: 'https://github.com/owner/repo/pull/77',
          labels: [{ name: 'automation' }, { name: 'openspec-change-applying' }],
          author: { login: overrides.author ?? 'dsh-agent[bot]' },
          headRepositoryOwner: { login: 'owner' },
          headRepository: { name: 'repo', owner: { login: 'owner' } },
          baseRepository: { name: 'repo', owner: { login: 'owner' } },
        }),
      )
    }
    return ok()
  })
}

interface TaskCoverage {
  readonly checked: number
  readonly passed: number
  readonly missing: readonly string[]
  readonly at?: string
}

/** The workflows task-review coverage and lane verdicts the publication reads. */
function taskReviewApi(
  tasks?: TaskCoverage,
  verdicts: Readonly<Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>> = { 'the change': 'PASS' },
): ReviewStatusApi {
  const coverage =
    tasks === undefined
      ? {}
      : {
          auth: {
            spec: null,
            tasks: { ...tasks, at: tasks.at ?? '2026-12-12T00:00:00.000Z' },
          },
        }
  return {
    summaries: () => Promise.resolve(coverage),
    assignmentStatus: (workspace, request) => {
      const unit = request.kind === 'task' ? 'the change' : (request.sectionKey ?? '')
      const verdict = verdicts[unit]
      return Promise.resolve({
        status:
          verdict === 'PASS'
            ? ('current-pass' as const)
            : verdict === 'FINDINGS'
              ? ('current-findings' as const)
              : verdict === 'ERROR'
                ? ('current-error' as const)
                : ('pending' as const),
        current: verdict === 'PASS',
        kind: request.kind,
        change: request.change,
        worktree: workspace,
        checkedTaskIds: request.assignedTaskIds ?? [],
        ...(request.runId === undefined ? {} : { runId: request.runId }),
        reason: 'test task status',
      })
    },
  }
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
      reviews: taskReviewApi({ checked: 1, passed: 1, missing: [] }),
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(opened.number).toBe(77)
    expect(opened.issues).toEqual([7])
    const create = gh.calls.find((call) => call.args[1] === 'create' && call.args[0] === 'pr')
    expect(create?.args.join('\n')).toContain('Refs #7')
    expect(create?.args.join(' ')).not.toContain('Fixes')
    expect(create?.args).toContain('openspec-change-applying')
    expect(create?.env?.GH_TOKEN).toBe('token')
    const push = gh.calls.find((call) => call.args[0] === 'push')
    // The SSH origin is normalised to the HTTPS URL the app token may push to.
    expect(push?.args[1]).toBe('https://github.com/owner/repo.git')
    expect(push?.env?.GIT_CONFIG_VALUE_0).toContain('AUTHORIZATION: basic')
  })

  it('publishes one pull request for grouped issues with exact Refs and the change-applying label', async () => {
    const root = await implementationWorkspace()
    const changeDirectory = join(changeWorkspacePath(root), 'openspec', 'changes', 'auth')
    await writeFile(join(changeDirectory, 'proposal.md'), 'Fixes #7\nFixes #8\n', 'utf8')
    const gh = pullRequestStub({ body: 'Refs #7\nRefs #8' })
    const opened = await openImplementationPullRequest({
      root,
      config: configAt(root),
      change: 'auth',
      git: gh,
      gh,
      token: 'token',
      title: 'Implement auth',
      body: 'Shared implementation.',
      reviews: taskReviewApi({ checked: 1, passed: 1, missing: [] }),
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(opened.issues).toEqual([7, 8])
    const create = gh.calls.find((call) => call.args[0] === 'pr' && call.args[1] === 'create')
    expect(create?.args.join('\n')).toContain('Refs #7\nRefs #8')
    expect(create?.args).toContain('openspec-change-applying')
  })

  it('refuses a pull request read-back authored by a foreign account', async () => {
    const root = await implementationWorkspace()
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const gh = pullRequestStub({ author: 'stranger' })
    await expect(
      openImplementationPullRequest({
        root,
        config: configAt(root),
        change: 'auth',
        git: gh,
        gh,
        token: 'token',
        title: 'Implement auth',
        body: 'The implementation.',
        reviews: taskReviewApi({ checked: 1, passed: 1, missing: [] }),
        runId: 'run-1',
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow(/not authored by the app dsh-agent\[bot\]/u)
  })

  it('Refs #72 does not satisfy the Refs #7 implementation read-back', async () => {
    const root = await implementationWorkspace()
    const gh = pullRequestStub({ body: 'Refs #72' })
    await expect(
      openImplementationPullRequest({
        root,
        config: configAt(root),
        change: 'auth',
        git: gh,
        gh,
        token: 'token',
        title: 'Implement auth',
        body: 'The implementation.',
        reviews: taskReviewApi({ checked: 1, passed: 1, missing: [] }),
        runId: 'run-1',
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow(/read back without "Refs #7"/u)
  })

  it('refuses a non-GitHub origin instead of pushing with the machine credentials', async () => {
    const root = await implementationWorkspace()
    const gh = pullRequestStub({ remote: 'ssh://git@example.com/owner/repo.git\n' })
    const reviews = taskReviewApi({ checked: 1, passed: 1, missing: [] })
    await expect(
      openImplementationPullRequest({
        root,
        config: configAt(root),
        change: 'auth',
        git: gh,
        gh,
        token: 'token',
        title: 'Implement auth',
        reviews,
        runId: 'run-1',
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('set an origin the app token can push')
    expect(gh.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('refuses unchecked tasks, an archive, a closing-keyword body, and a version change', async () => {
    const root = await implementationWorkspace()
    const passing = taskReviewApi({ checked: 1, passed: 1, missing: [] })
    await writeFile(
      join(changeWorkspacePath(root), 'openspec', 'changes', 'auth', 'tasks.md'),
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
        reviews: passing,
        runId: 'run-1',
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('unchecked tasks')

    const archived = await implementationWorkspace()
    await mkdir(
      join(changeWorkspacePath(archived), 'openspec', 'changes', 'archive', '2026-01-01-auth'),
      { recursive: true },
    )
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
        reviews: passing,
        runId: 'run-1',
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('archive')

    for (const closing of ['Fixes #7', 'Closes #7', 'Resolves #7']) {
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
          body: closing,
          reviews: passing,
          runId: 'run-1',
          now: NOW,
          clock: CLOCK,
        }),
      ).rejects.toThrow('closing keyword')
    }

    const versioned = await implementationWorkspace()
    await writeFile(
      join(changeWorkspacePath(versioned), 'package.json'),
      '{"version":"6.2.0"}\n',
      'utf8',
    )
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
        reviews: passing,
        runId: 'run-1',
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('version')
  })

  it('refuses to publish a task review that is missing, partial, or not a PASS', async () => {
    const root = await implementationWorkspace()
    const gh = pullRequestStub()
    // The workflows summary carries no coverage at all: the record is missing.
    await expect(
      openImplementationPullRequest({
        root,
        config: configAt(root),
        change: 'auth',
        git: gh,
        gh,
        token: 'token',
        title: 'Implement auth',
        reviews: taskReviewApi(undefined),
        runId: 'run-1',
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow('task-review coverage')
    // A FINDINGS settlement leaves its checked task uncovered, and a partial
    // record covers only some of the checked tasks.
    for (const coverage of [
      { checked: 1, passed: 0, missing: ['1.1'] },
      { checked: 2, passed: 1, missing: ['2.4'] },
    ]) {
      await expect(
        openImplementationPullRequest({
          root,
          config: configAt(root),
          change: 'auth',
          git: gh,
          gh,
          token: 'token',
          title: 'Implement auth',
          reviews: taskReviewApi(coverage),
          runId: 'run-1',
          now: NOW,
          clock: CLOCK,
        }),
      ).rejects.toThrow('no current task-review PASS')
    }
    expect(gh.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('stops publication after the lane status reported FINDINGS', async () => {
    const root = await implementationWorkspace()
    const gh = pullRequestStub()
    const gate: ReviewStatusApi = {
      summaries: () =>
        Promise.resolve({
          auth: { spec: null, tasks: { checked: 1, passed: 0, missing: ['1.1'] } },
        }),
      assignmentStatus: (workspace, request) =>
        Promise.resolve({
          status: 'current-findings' as const,
          current: false,
          kind: request.kind,
          change: request.change,
          worktree: workspace,
          reason: 'test findings',
        }),
    }
    const tool = implementationTool(root, { git: gh, gh, openspec: gh }, gate)
    const stopped = (await tool.execute(
      { action: 'status', change: 'auth', lanes: ['the change'] },
      EXEC,
    )) as { advance: { done: boolean; stop?: { verdict: string } } }
    expect(stopped.advance).toMatchObject({ done: false, stop: { verdict: 'FINDINGS' } })
    await expect(
      tool.execute(
        { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('no current task-review PASS')
    expect(
      gh.calls.some(
        (call) => call.args[0] === 'push' || (call.args[0] === 'pr' && call.args[1] === 'create'),
      ),
    ).toBe(false)
  })

  it('refuses to publish while the dispatched lane worktree holds FINDINGS', async () => {
    const root = await implementationWorkspace()
    const gh = pullRequestStub()
    // The checkout's own coverage says PASS; the executor's lane does not.
    const gate: ReviewStatusApi = {
      summaries: () =>
        Promise.resolve({
          auth: {
            spec: null,
            tasks: { checked: 1, passed: 1, missing: [], at: '2026-12-12T00:00:00.000Z' },
          },
        }),
      assignmentStatus: (workspace, request) =>
        Promise.resolve({
          status: 'current-findings' as const,
          current: false,
          kind: request.kind,
          change: request.change,
          worktree: workspace,
          reason: 'test findings',
        }),
    }
    const tool = implementationTool(root, { git: gh, gh, openspec: gh }, gate)
    await expect(
      tool.execute(
        { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('reported FINDINGS')
    expect(
      gh.calls.some(
        (call) => call.args[0] === 'push' || (call.args[0] === 'pr' && call.args[1] === 'create'),
      ),
    ).toBe(false)
  })

  it('refuses a current PASS that never covered a dispatched task', async () => {
    // 1.2 was dispatched; the reviewed set no longer contains it.
    const root = await dispatchedWorkspace('- [ ] 1.1 One\n- [ ] 1.2 Two\n')
    await writeFile(
      join(changeWorkspacePath(root), 'openspec', 'changes', 'auth', 'tasks.md'),
      '- [x] 1.1 One\n',
      'utf8',
    )
    const gh = pullRequestStub()
    const tool = implementationTool(
      root,
      { git: gh, gh, openspec: gh },
      taskReviewApi({ checked: 1, passed: 1, missing: [] }),
    )
    await expect(
      tool.execute(
        { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('omits the dispatched task 1.2')
    expect(
      gh.calls.some(
        (call) => call.args[0] === 'push' || (call.args[0] === 'pr' && call.args[1] === 'create'),
      ),
    ).toBe(false)
  })

  it('refuses a review the journal already consumed for an assignment', async () => {
    const root = await implementationWorkspace()
    // An earlier PASS settled at the same review time was already consumed.
    await appendJournalEntry(root, {
      kind: 'assignment',
      key: 'auth/earlier/1/1.1',
      phase: 'confirmed',
      runId: 'run-1',
      change: 'auth',
      data: { tasks: ['1.1'], revision: SHA },
    })
    const consumed = await consumeReviewEvidence(root, {
      runId: 'run-1',
      reviewId: 'auth/1@2026-12-12T00:00:00.000Z',
      assignment: 'auth/earlier/1/1.1',
      coverage: ['1.1'],
      result: 'PASS',
    })
    expect(consumed.consumed).toBe(true)
    const gh = pullRequestStub()
    const tool = implementationTool(
      root,
      { git: gh, gh, openspec: gh },
      taskReviewApi({ checked: 1, passed: 1, missing: [] }),
    )
    await expect(
      tool.execute(
        { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('already consumed')
    expect(
      gh.calls.some(
        (call) => call.args[0] === 'push' || (call.args[0] === 'pr' && call.args[1] === 'create'),
      ),
    ).toBe(false)
  })

  it('refuses to open the pull request after another run took the checkout lock', async () => {
    const root = await implementationWorkspace()
    const heldLock = await readCheckoutLock(root)
    await releaseCheckoutLock(root, 'run-1', 'implementation', heldLock?.attempt ?? '')
    await acquireRunLock(root, 'run-2')
    const gh = pullRequestStub()
    const tool = implementationTool(
      root,
      { git: gh, gh, openspec: gh },
      taskReviewApi({ checked: 1, passed: 1, missing: [] }),
    )
    await expect(
      tool.execute(
        { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('the checkout lock is foreign')
    expect(
      gh.calls.some(
        (call) => call.args[0] === 'push' || (call.args[0] === 'pr' && call.args[1] === 'create'),
      ),
    ).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 8.5 Archive, H2, merge wait, and unarchive
// ---------------------------------------------------------------------------

describe('archive path', () => {
  async function archivedWorkspace(
    options: {
      readonly tasks?: string
      readonly pushFailures?: number
      readonly cleanAfterCommit?: boolean
      readonly revokeOnCommit?: boolean
      readonly extraStatusLine?: string
      readonly remoteHeadAfterPush?: string
      readonly changeFiles?: Readonly<Record<string, string>>
      readonly mainSpecBefore?: string
      readonly mainSpecAfter?: string
      readonly restoredSpec?: string
      readonly parentSpec?: string
      readonly onApply?: () => void
      readonly onCommit?: () => void
      readonly liveOverride?: () => Record<string, unknown>
      readonly diff?: (args: readonly string[]) => CommandResult | undefined
    } = {},
  ): Promise<{
    root: string
    workspace: string
    git: Stub
    gh: Stub
    receipts: AutomationReceiptApi
    state: {
      phase: string
      /** Whether the archive commit already ran: it produces H2. */
      committed: boolean
      restored: boolean
      remoteHead: string
      reviews: Array<Record<string, unknown>>
    }
  }> {
    const root = await tempRoot()
    const workspace = changeWorkspacePath(root)
    const changeFiles = options.changeFiles ?? { 'proposal.md': 'Fixes #7\n' }
    const archiveBase = 'openspec/changes/archive/2026-01-01-auth'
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
    await writeCloseoutPlan(root, 'auth', [7])
    const state = {
      phase: 'prepare',
      committed: false,
      restored: false,
      remoteHead: H1,
      reviews: [
        {
          id: 3,
          author: { login: 'owner' },
          state: 'APPROVED',
          commit: { oid: H1 },
          submittedAt: '2026-01-01T01:00:00.000Z',
        },
      ] as Array<Record<string, unknown>>,
    }
    let pushAttempts = 0
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(`worktree ${workspace}\nbranch refs/heads/automation/impl/auth\n\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (command === 'git' && args[0] === 'commit') {
        state.committed = true
        options.onCommit?.()
        if (state.phase === 'unarchive') state.restored = true
        if (options.revokeOnCommit === true) {
          state.reviews = [
            {
              id: 2,
              author: { login: 'owner' },
              state: 'APPROVED',
              commit: { oid: H1 },
              submittedAt: '2026-01-01T00:30:00.000Z',
            },
            {
              id: 3,
              author: { login: 'owner' },
              state: 'DISMISSED',
              commit: { oid: H1 },
              submittedAt: '2026-01-01T01:00:00.000Z',
            },
          ]
        }
        return ok()
      }
      if (command === 'git' && args[0] === 'rev-list') {
        const target = args.at(-1)
        if (target === H3) return ok(`${H3} ${H2}\n`)
        if (
          target === H2 ||
          (target === 'HEAD' && (state.committed || state.phase !== 'prepare'))
        ) {
          return ok(`${H2} ${H1}\n`)
        }
        return ok(`${H1}\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse') {
        if (state.phase === 'prepare') return ok(`${H1}\n`)
        if (state.phase === 'commit') return ok(`${state.committed ? H2 : H1}\n`)
        if (!state.restored && options.parentSpec !== undefined) return ok(`${'e'.repeat(40)}\n`)
        return ok(`${state.restored ? H3 : H2}\n`)
      }
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'status') {
        if (state.phase === 'unarchive') return ok('')
        if (state.committed && options.cleanAfterCommit === true) return ok('')
        const entries = Object.keys(changeFiles).flatMap((relative) => [
          ` D openspec/changes/auth/${relative}`,
          `?? ${archiveBase}/${relative}`,
        ])
        if (
          options.mainSpecBefore !== undefined &&
          (options.mainSpecAfter ?? options.mainSpecBefore) !== options.mainSpecBefore
        ) {
          entries.push(' M openspec/specs/core/spec.md')
        }
        return ok(`${entries.join('\n')}\n${options.extraStatusLine ?? ''}`)
      }
      if (command === 'git' && args[0] === 'push') {
        pushAttempts += 1
        if (pushAttempts <= (options.pushFailures ?? 0)) return failed('network lost')
        state.remoteHead =
          options.remoteHeadAfterPush ?? (state.restored ? H3 : state.committed ? H2 : H1)
        return ok()
      }
      if (command === 'git' && args[0] === 'diff') {
        const custom = options.diff?.(args)
        if (custom !== undefined) return custom
        if (args.includes('--name-status')) {
          const entries = Object.keys(changeFiles).map(
            (relative) => `R100\topenspec/changes/auth/${relative}\t${archiveBase}/${relative}`,
          )
          if (
            options.mainSpecBefore !== undefined &&
            (options.mainSpecAfter ?? options.mainSpecBefore) !== options.mainSpecBefore
          ) {
            entries.push('M\topenspec/specs/core/spec.md')
          }
          return ok(entries.length === 0 ? '' : `${entries.join('\n')}\n`)
        }
        return ok(
          'diff --git a/openspec/specs/core/spec.md b/openspec/specs/core/spec.md\n--- a/openspec/specs/core/spec.md\n+++ b/openspec/specs/core/spec.md\n@@ -1 +1 @@\n-before\n+archived\n',
        )
      }
      if (command === 'git' && args[0] === 'show') {
        const spec = args[1] ?? ''
        const separator = spec.indexOf(':')
        const revision = spec.slice(0, separator)
        const path = spec.slice(separator + 1)
        if (path.endsWith('tasks.md')) return ok(options.tasks ?? '')
        if (path === 'openspec/specs/core/spec.md' && options.mainSpecBefore !== undefined) {
          if (revision === H1) return ok(options.mainSpecBefore)
          if (revision === H2) return ok(options.mainSpecAfter ?? options.mainSpecBefore)
          if (revision === H3) return ok(options.restoredSpec ?? options.mainSpecBefore)
          if (revision === `${H3}^` || revision === 'e'.repeat(40)) {
            return ok(options.parentSpec ?? options.mainSpecAfter ?? options.mainSpecBefore)
          }
        }
        for (const [relative, content] of Object.entries(changeFiles)) {
          if (
            path === `openspec/changes/auth/${relative}` &&
            (revision === H1 ||
              revision === H3 ||
              (revision === 'HEAD' && state.phase === 'prepare'))
          ) {
            return ok(content)
          }
          if (path === `${archiveBase}/${relative}` && revision === H2) return ok(content)
        }
        return failed('no such path')
      }
      if (command === 'git' && args[0] === 'ls-tree') {
        const revision = args[4]
        const prefix = args[6] ?? ''
        let paths: string[] = []
        const activePrefix = 'openspec/changes/auth'
        if (
          (revision === H1 || revision === H3) &&
          (prefix === activePrefix || prefix.startsWith(`${activePrefix}/`))
        ) {
          const normalized = prefix.endsWith('/') ? prefix : `${prefix}/`
          paths = Object.keys(changeFiles)
            .map((relative) => `${activePrefix}/${relative}`)
            .filter((path) => path.startsWith(normalized))
        } else if (
          (revision === H2 || revision === H3) &&
          (prefix === activePrefix || prefix === `${activePrefix}/`) &&
          (revision === H2 || state.restored)
        ) {
          paths = []
        } else if (revision === H2 && prefix === 'openspec/changes/archive') {
          paths = Object.keys(changeFiles).map((relative) => `${archiveBase}/${relative}`)
        }
        return ok(paths.length === 0 ? '' : `${paths.join('\0')}\0`)
      }
      if (command === 'git' && args[0] === 'ls-remote') {
        return ok(`${state.remoteHead}\trefs/heads/automation/impl/auth\n`)
      }
      if (command === 'git' && args[0] === 'mv') {
        const from = join(workspace, args[1] ?? '')
        const to = join(workspace, args[2] ?? '')
        mkdirSync(dirname(to), { recursive: true })
        renameSync(from, to)
        return ok()
      }
      if (command === 'git' && args[0] === 'apply') {
        options.onApply?.()
        return ok()
      }
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            headRefName: 'automation/impl/auth',
            headRefOid: state.remoteHead,
            baseRefName: 'main',
            state: 'OPEN',
            reviews: state.reviews,
            author: { login: 'app/dsh-agent', is_bot: true },
            headRepository: { nameWithOwner: 'owner/repo' },
            headRepositoryOwner: { login: 'owner' },
            statusCheckRollup: [
              { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' },
            ],
            ...(options.liveOverride?.() ?? {}),
          }),
        )
      }
      return ok()
    })
    state.phase = 'prepare'
    return { root, workspace, git, gh, receipts: receiptApi(), state }
  }

  it('keeps the archive commit as one push under the standing H1 approval', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace()
    const prepared = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(prepared).toMatchObject({
      ok: true,
      h1: H1,
      command: 'openspec archive auth --yes',
    })
    // The archive command moved the change and synced the specs.
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    const committed = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(committed.ok).toBe(true)
    expect(committed.h2).toBe(H2)
    const record = await readMonitorRecord(root, 5)
    expect(record?.archive).toMatchObject({ h1: H1, h2: H2, change: 'auth' })
    const push = git.calls.find((call) => call.args[0] === 'push')
    expect(push?.args[1]).toBe('https://github.com/owner/repo.git')
    expect(push?.args.join(' ')).not.toContain('--force')
    // The archive push is one publication: intent before it, confirmation after.
    const facts = ((await readJournal(root))?.entries ?? []).filter(
      (entry) => entry.kind === 'publication',
    )
    expect(
      facts.map(
        (entry) =>
          `${entry.phase} ${String(entry.data?.['destination'])} ${String(entry.data?.['revision'])}`,
      ),
    ).toEqual(['attempted branch/archive/auth ' + H2, 'confirmed branch/archive/auth ' + H2])
  })

  it('refuses the archive commit without a confirmed H1 review', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace()
    expect(
      await prepareArchive({
        root,
        change: 'auth',
        pullRequest: 5,
        git,
        gh,
        receipts,
        runId: 'run-1',
        token: 'token',
        now: NOW,
        clock: CLOCK,
      }),
    ).toMatchObject({ ok: true, h1: H1 })
    await rm(join(root, '.dsh', 'backlog', 'approvals'), { recursive: true, force: true })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    const committed = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(committed.ok).toBe(false)
    if (committed.ok === false) expect(committed.reason).toContain('owner has not approved')
    expect(git.calls.some((call) => call.args[0] === 'commit')).toBe(false)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('refuses the archive when the GitHub head already moved past the approved H1', async () => {
    const { root, workspace, git, gh, receipts } = await archivedWorkspace()
    const moved = new Stub((command, args) =>
      command === 'gh' && args[0] === 'pr' && args[1] === 'view'
        ? ok(
            JSON.stringify({
              headRefName: 'automation/impl/auth',
              headRefOid: H2,
              state: 'OPEN',
            }),
          )
        : ok(),
    )
    const prepared = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh: moved,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(prepared.ok).toBe(false)
    if (prepared.ok === false) expect(prepared.reason).toContain('not the owner-approved head')
    // A preparation made on the approved H1 is not enough: the commit re-reads
    // the same live head and refuses the moved branch.
    expect(
      await prepareArchive({
        root,
        change: 'auth',
        pullRequest: 5,
        git,
        gh,
        receipts,
        runId: 'run-1',
        token: 'token',
        now: NOW,
        clock: CLOCK,
      }),
    ).toMatchObject({ ok: true, h1: H1 })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    // The commit stage reads the same live head again: it pushes nothing.
    const committed = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh: moved,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(committed.ok).toBe(false)
    expect(git.calls.some((call) => call.args[0] === 'commit')).toBe(false)
  })

  it('refuses the archive when the receipt no longer matches the re-planned branch', async () => {
    const { root, git, gh } = await archivedWorkspace()
    const refused = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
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
      clock: CLOCK,
    })
    expect(refused.ok).toBe(false)
    if (refused.ok === false) expect(refused.reason).toContain('archive-time receipt check refused')
    expect(git.calls.some((call) => call.args[0] === 'commit')).toBe(false)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('accepts a string review id from the GitHub CLI and refuses a dismissed or superseded one', async () => {
    const { root, git, gh, receipts, state } = await archivedWorkspace()
    const approved = {
      id: 'PRR_example',
      author: { login: 'owner' },
      state: 'APPROVED',
      commit: { oid: H1 },
      submittedAt: '2026-01-01T01:00:00.000Z',
    }
    state.reviews = [approved]
    await writeApproval(root, 5, {
      reviewId: 'PRR_example',
      commitSha: H1,
      approvedAt: '2026-01-01T01:00:00.000Z',
    })
    const input = {
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    }
    expect(await prepareArchive(input)).toMatchObject({ ok: true, h1: H1 })

    state.reviews = [{ ...approved, state: 'DISMISSED' }]
    const dismissed = await prepareArchive(input)
    expect(dismissed.ok).toBe(false)
    if (dismissed.ok === false) expect(dismissed.reason).toContain('standing APPROVED')

    state.reviews = [
      approved,
      {
        ...approved,
        id: 'PRR_later',
        state: 'CHANGES_REQUESTED',
        submittedAt: '2026-01-01T02:00:00.000Z',
      },
    ]
    const superseded = await prepareArchive(input)
    expect(superseded.ok).toBe(false)
    if (superseded.ok === false) expect(superseded.reason).toContain('superseded')
  })

  it('matches the saved REST numeric review id to the live GraphQL node id across approve and archive', async () => {
    const { root, git, gh, receipts, state } = await archivedWorkspace()
    const approved = {
      id: 'PRR_example',
      author: { login: 'owner' },
      state: 'APPROVED',
      commit: { oid: H1 },
      submittedAt: '2026-01-01T01:00:00.000Z',
    }
    state.reviews = [approved]
    await writeApproval(root, 5, {
      reviewId: 80,
      nodeId: 'PRR_example',
      commitSha: H1,
      approvedAt: '2026-01-01T01:00:00.000Z',
    })
    const input = {
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    }
    expect(await prepareArchive(input)).toMatchObject({ ok: true, h1: H1 })
    state.reviews = [{ ...approved, state: 'DISMISSED' }]
    expect(await prepareArchive(input)).toMatchObject({ ok: false })
  })

  it('refuses both archive stages through the public tool after the H1 review is dismissed', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace()
    const approved = state.reviews
    state.reviews = [
      {
        id: 3,
        author: { login: 'owner' },
        state: 'DISMISSED',
        commit: { oid: H1 },
        submittedAt: '2026-01-01T01:00:00.000Z',
      },
    ]
    const reviews: ReviewStatusApi = {
      summaries: () => Promise.resolve({}),
      integrationPass: () => Promise.resolve(true),
    }
    const tool = implementationTool(root, { git, gh, openspec: git }, reviews, receipts)
    const prepared = (await tool.execute(
      { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(prepared.ok).toBe(false)
    expect(prepared.reason).toContain('standing APPROVED')
    // A confirmed preparation exists only while the review stands; the commit
    // stage re-reads the live review and refuses it after the dismissal.
    state.reviews = approved
    expect(
      (await tool.execute(
        { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
        EXEC,
      )) as { ok: boolean },
    ).toMatchObject({ ok: true })
    state.reviews = [
      {
        id: 3,
        author: { login: 'owner' },
        state: 'DISMISSED',
        commit: { oid: H1 },
        submittedAt: '2026-01-01T01:00:00.000Z',
      },
    ]
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    const committed = (await tool.execute(
      { action: 'archive-commit', change: 'auth', pullRequest: 5, runId: 'run-1', h1: H1 },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(committed.ok).toBe(false)
    expect(committed.reason).toContain('standing APPROVED')
    expect(git.calls.some((call) => call.args[0] === 'commit')).toBe(false)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('refuses to push the archive commit when the H1 review is dismissed during local commit creation', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      revokeOnCommit: true,
    })
    const prepared = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(prepared).toMatchObject({ ok: true, h1: H1 })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    const committed = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(committed.ok).toBe(false)
    if (committed.ok === false) expect(committed.reason).toContain('standing APPROVED')
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
  })

  it('restores the change on a late remark and records the new head', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace()
    state.phase = 'unarchive'
    const monitor = await readMonitorRecord(root, 5)
    expect(monitor).toBeUndefined()
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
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
    const tool = implementationTool(root, { git, gh, openspec: git }, undefined, receipts)
    const restored = (await tool.execute(
      { action: 'unarchive', change: 'auth', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head?: string }
    expect(restored).toMatchObject({ ok: true, head: H3 })
    expect(git.calls.some((call) => call.args[0] === 'mv')).toBe(true)
    // The archive commit's synchronized main specs are reversed, not the whole
    // current spec tree, so an independent later change survives.
    const diff = git.calls.find(
      (call) => call.args[0] === 'diff' && !call.args.includes('--name-status'),
    )
    expect(diff?.args.join(' ')).toBe(`diff ${H1} ${H2} --full-index -- openspec/specs`)
    expect(
      git.calls.some(
        (call) =>
          call.args[0] === 'apply' &&
          call.args[1] === '--reverse' &&
          call.args[2] === '--3way' &&
          call.args[3] === '--index',
      ),
    ).toBe(true)
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
    // The remark push is one publication of the restored head.
    const facts = ((await readJournal(root))?.entries ?? []).filter(
      (entry) => entry.kind === 'publication',
    )
    expect(
      facts.map(
        (entry) =>
          `${entry.phase} ${String(entry.data?.['destination'])} ${String(entry.data?.['revision'])}`,
      ),
    ).toEqual(['attempted branch/unarchive/auth ' + H3, 'confirmed branch/unarchive/auth ' + H3])
  })

  it('publishes H2 only through a confirmed preparation and a current integration PASS', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace()
    let integration = false
    let checks = 0
    const reviews: ReviewStatusApi = {
      summaries: () => Promise.resolve({}),
      integrationPass: () => {
        checks += 1
        return Promise.resolve(integration)
      },
    }
    const tool = implementationTool(root, { git, gh, openspec: git }, reviews, receipts)
    // The standard shell command already moved the change; a direct commit must
    // still refuse because no archive-preparation confirmed this PR and H1.
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    const direct = (await tool.execute(
      { action: 'archive-commit', change: 'auth', pullRequest: 5, runId: 'run-1', h1: H1 },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(direct.ok).toBe(false)
    expect(direct.reason).toContain('archive-prepare')
    expect(git.calls.some((call) => call.args[0] === 'commit' || call.args[0] === 'push')).toBe(
      false,
    )

    state.phase = 'prepare'
    const noPass = (await tool.execute(
      { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(noPass.ok).toBe(false)
    expect(noPass.reason).toContain('integration review')
    expect(checks).toBeGreaterThan(0)

    integration = true
    expect(
      (await tool.execute(
        { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
        EXEC,
      )) as { ok: boolean },
    ).toMatchObject({ ok: true })

    state.phase = 'commit'
    integration = false
    const stale = (await tool.execute(
      { action: 'archive-commit', change: 'auth', pullRequest: 5, runId: 'run-1', h1: H1 },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(stale.ok).toBe(false)
    expect(stale.reason).toContain('integration review')
    expect(git.calls.some((call) => call.args[0] === 'commit')).toBe(false)

    integration = true
    const committed = (await tool.execute(
      { action: 'archive-commit', change: 'auth', pullRequest: 5, runId: 'run-1', h1: H1 },
      EXEC,
    )) as { ok: boolean; h2?: string }
    expect(committed).toMatchObject({ ok: true, h2: H2 })
    expect((await readMonitorRecord(root, 5))?.archive?.h2).toBe(H2)
  })

  it('refuses both archive stages when the review service is unavailable', async () => {
    const { root, workspace, git, gh, receipts } = await archivedWorkspace()
    const tool = buildImplementationTool({
      resolveRoot: () => root,
      gh,
      git,
      openspec: git,
      token: () => Promise.resolve('token'),
      reviews: () => undefined,
      receipts: () => receipts,
      readConfig: () => configAt(root),
      now: () => NOW,
    })
    await expect(
      tool.execute(
        { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('review status service is unavailable')
    // The standard archive command already moved the change; the commit stage
    // still publishes nothing without the integration check.
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    await expect(
      tool.execute(
        { action: 'archive-commit', change: 'auth', pullRequest: 5, runId: 'run-1', h1: H1 },
        EXEC,
      ),
    ).rejects.toThrow('review status service is unavailable')
    expect(git.calls.some((call) => call.args[0] === 'commit' || call.args[0] === 'push')).toBe(
      false,
    )

    // A service without the integration check is unavailable too.
    const partial = implementationTool(
      root,
      { git, gh, openspec: git },
      { summaries: () => Promise.resolve({}) },
      receipts,
    )
    const prepared = (await partial.execute(
      { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(prepared.ok).toBe(false)
    expect(prepared.reason).toContain('integration review status is unavailable')
    expect(git.calls.some((call) => call.args[0] === 'commit' || call.args[0] === 'push')).toBe(
      false,
    )
  })

  it('never restores another pull request archive record', async () => {
    const { root, workspace, gh, receipts } = await archivedWorkspace()
    const { writeMonitorRecord } = await import('../src/host/state.ts')
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-02-beta'), {
      recursive: true,
    })
    const record = (change: string, pullRequest: number) => ({
      change,
      pullRequest,
      h1: H1,
      h2: H2,
      archivedAt: new Date(NOW).toISOString(),
    })
    await writeMonitorRecord(root, 5, { archive: record('auth', 5) })
    await writeMonitorRecord(root, 6, { archive: record('beta', 6) })
    const beta = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          `worktree ${changeWorkspacePath(root, 'beta')}\nbranch refs/heads/automation/impl/beta\n\n`,
        )
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/beta\n')
      }
      if (command === 'git' && args[0] === 'remote') {
        return ok('https://github.com/owner/repo.git\n')
      }
      return ok()
    })
    const tool = implementationTool(root, { git: beta, gh, openspec: beta }, undefined, receipts)
    const restored = (await tool.execute(
      { action: 'unarchive', change: 'beta', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(restored.ok).toBe(false)
    expect(restored.reason).toContain('archived "auth"')
    expect(beta.calls.some((call) => call.args[0] === 'mv')).toBe(false)
    expect((await readMonitorRecord(root, 5))?.archive?.change).toBe('auth')
    expect((await readMonitorRecord(root, 6))?.archive?.change).toBe('beta')
  })

  it('refuses archive without H1 adoption evidence and the issue closeout plan', async () => {
    const { root, git, gh, receipts } = await archivedWorkspace()
    await rm(join(root, '.dsh', 'backlog', 'closeouts', 'auth.json'), { force: true })
    const missingCloseout = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(missingCloseout.ok).toBe(false)
    expect(missingCloseout.reason).toMatch(/closeout plan/u)
    await writeCloseoutPlan(root, 'auth', [7])
    const refusedReceipt = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts: receiptApi({
        verify: () =>
          Promise.resolve({ ok: false as const, reason: 'the receipt signature is invalid' }),
      }),
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(refusedReceipt.ok).toBe(false)
    expect(refusedReceipt.reason).toMatch(/receipt check refused/u)
    expect(git.calls.some((call) => call.args[0] === 'push' || call.args[0] === 'commit')).toBe(
      false,
    )
  })

  it('obtains and records H1 adoption through the workflows Host for a direct or revised plan', async () => {
    const { root, git, gh } = await archivedWorkspace()
    const receipts = receiptApi({
      verify: () => Promise.resolve({ ok: false as const, reason: 'no valid host-signed receipt' }),
      issue: () => Promise.resolve({ ok: true as const, digest: 'f'.repeat(64), kind: 'adoption' }),
    })
    const prepared = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      checks: [{ name: 'ci', status: 'completed', conclusion: 'success' }],
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(prepared).toMatchObject({ ok: true, h1: H1 })
    const facts = ((await readJournal(root))?.entries ?? []).filter(
      (entry) => entry.kind === 'archive' && entry.key === `adoption/auth/${H1}`,
    )
    expect(facts).toHaveLength(1)
    expect(facts[0]?.phase).toBe('confirmed')
    expect(facts[0]?.data?.['digest']).toBe('f'.repeat(64))
    expect(facts[0]?.data?.['source']).toBe('issued-at-h1')
  })

  it('issues the direct-plan H1 receipt in the change worktree so the standard archive gate allows it', async () => {
    const root = await tempRoot()
    const workspace = changeWorkspacePath(root)
    cleanups.push(async () => {
      await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    await mkdir(workspace, { recursive: true })
    const runGit = (...args: string[]): string =>
      execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim()
    runGit('init')
    runGit('config', 'user.name', 'direct-plan-test')
    runGit('config', 'user.email', 'direct-plan-test@example.test')
    runGit('config', 'core.autocrlf', 'false')
    runGit('checkout', '-b', 'automation/impl/auth')
    const files: Readonly<Record<string, string>> = {
      'openspec/changes/auth/.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
      'openspec/changes/auth/proposal.md': 'Fixes #7\n',
      'openspec/changes/auth/tasks.md': '- [ ] 1.1 Task\n',
      'openspec/changes/auth/specs/auth/spec.md':
        '## ADDED Requirements\n\n### Requirement: Auth\n\nThe system SHALL authenticate.\n',
    }
    for (const [relative, content] of Object.entries(files)) {
      await mkdir(dirname(join(workspace, relative)), { recursive: true })
      await writeFile(join(workspace, relative), content, 'utf8')
    }
    runGit('add', '-A')
    runGit('commit', '-m', 'direct plan h1')
    const h1 = runGit('rev-parse', 'HEAD')
    await acquireRunLock(root, 'run-1')
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    await writePresentation(root, 5, {
      headSha: h1,
      presentedAt: '2026-01-01T00:00:00.000Z',
    })
    await writeApproval(root, 5, {
      reviewId: 3,
      commitSha: h1,
      approvedAt: '2026-01-01T01:00:00.000Z',
    })
    await writeCloseoutPlan(root, 'auth', [7])
    const digest = await currentSpecDigest(workspace, 'auth')
    expect(typeof digest).toBe('string')
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'spec-review',
      'auth',
      'spec.json',
    )
    await mkdir(dirname(recordPath), { recursive: true })
    await writeFile(
      recordPath,
      `${JSON.stringify(
        {
          rule: 'spec-review',
          change: 'auth',
          phase: 'spec',
          scope: 'whole',
          digest,
          verdict: 'PASS',
          findings: [],
          time: '2026-01-01T00:00:00.000Z',
          target: { provider: 'codex-subagent' },
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    const auth = HostAuth.fromKey('direct-plan-archive-gate-test-key')
    const receipts = createAutomationReceiptService({
      auth: () => Promise.resolve(auth),
      runGit: defaultGit,
      validate: () => Promise.resolve({ ok: true, detail: '' }),
    })
    const gh = new Stub((command, args) => {
      if (command !== 'gh') return ok()
      if (args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            headRefName: 'automation/impl/auth',
            headRefOid: h1,
            baseRefName: 'main',
            state: 'OPEN',
            reviews: [
              {
                id: 3,
                author: { login: 'owner' },
                state: 'APPROVED',
                commit: { oid: h1 },
                submittedAt: '2026-01-01T01:00:00.000Z',
              },
            ],
            author: { login: 'app/dsh-agent', is_bot: true },
            headRepository: { nameWithOwner: 'owner/repo' },
            headRepositoryOwner: { login: 'owner' },
            statusCheckRollup: [
              { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' },
            ],
          }),
        )
      }
      if (args[0] === 'api') return ok('[]')
      return ok()
    })
    const git: CommandRunner = {
      async run(command, args, options) {
        if (command !== 'git') return ok()
        if (args[0] === 'worktree' && args[1] === 'list') {
          return ok(`worktree ${workspace}\nbranch refs/heads/automation/impl/auth\n\n`)
        }
        if (args[0] === 'remote' && args[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        try {
          const stdout = execFileSync('git', [...args], {
            cwd: options?.cwd ?? workspace,
            encoding: 'utf8',
          })
          return ok(stdout)
        } catch (error) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: error instanceof Error ? error.message : String(error),
          }
        }
      },
    }
    const prepared = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      checks: [{ name: 'ci', status: 'completed', conclusion: 'success' }],
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(prepared).toMatchObject({ ok: true, h1 })
    // Separate stores: the H1 receipt exists only in the dedicated change
    // worktree, never in the automation root.
    expect(await readReceipt(workspace, 'auth', auth)).toBeDefined()
    expect(await listReceipts(root, auth)).toEqual([])
    const specRecord = await verifyWholeSpecRecord(workspace, 'auth')
    expect(specRecord.ok).toBe(true)
    const allowed = evaluateArchiveGate({
      change: 'auth',
      runs: [],
      receipts: await listReceipts(workspace, auth),
      specRecord,
    })
    expect(allowed.kind).toBe('allow')
    const refused = evaluateArchiveGate({
      change: 'auth',
      runs: [],
      receipts: await listReceipts(root, auth),
      specRecord,
    })
    expect(refused.kind).toBe('deny')
  })

  it('refuses archive publication without current committed task-review evidence for every checked task', async () => {
    const { root, git, gh, receipts } = await archivedWorkspace({
      tasks: '- [x] 1.1 Done\n',
    })
    const missing = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      reviews: {
        summaries: () =>
          Promise.resolve({
            auth: { spec: null, tasks: { checked: 1, passed: 0, missing: ['1.1'] } },
          }),
        integrationPass: () => Promise.resolve(true),
      },
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(missing.ok).toBe(false)
    expect(missing.reason).toMatch(/committed task-review evidence/u)
    const current = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      reviews: {
        summaries: () =>
          Promise.resolve({
            auth: { spec: null, tasks: { checked: 1, passed: 1, missing: [] } },
          }),
        integrationPass: () => Promise.resolve(true),
      },
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(current).toMatchObject({ ok: true, h1: H1 })
  })

  it('rejects an archive commit with unrelated staged edits or an unexpected second parent', async () => {
    const first = await archivedWorkspace()
    expect(
      await prepareArchive({
        root: first.root,
        change: 'auth',
        pullRequest: 5,
        git: first.git,
        gh: first.gh,
        receipts: first.receipts,
        runId: 'run-1',
        token: 'token',
        now: NOW,
        clock: CLOCK,
      }),
    ).toMatchObject({ ok: true })
    await mkdir(join(first.workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(first.workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    let committed = false
    const extraEdit = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(`worktree ${first.workspace}\nbranch refs/heads/automation/impl/auth\n\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (command === 'git' && args[0] === 'commit') {
        committed = true
        return ok()
      }
      if (command === 'git' && args[0] === 'rev-list') return ok(`${H2} ${H1}\n`)
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${committed ? H2 : H1}\n`)
      if (command === 'git' && args[0] === 'status') {
        return ok(
          ' D openspec/changes/auth/proposal.md\n?? openspec/changes/archive/2026-01-01-auth/proposal.md\n M packages/core/src/index.ts\n',
        )
      }
      if (command === 'git' && args[0] === 'diff') return ok('')
      if (command === 'git' && args[0] === 'remote') {
        return ok('https://github.com/owner/repo.git\n')
      }
      return ok()
    })
    const rejectedEdit = await commitArchive({
      root: first.root,
      change: 'auth',
      pullRequest: 5,
      git: extraEdit,
      gh: first.gh,
      receipts: first.receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(rejectedEdit.ok).toBe(false)
    expect(rejectedEdit.reason).toMatch(/unrelated edits/u)
    expect(extraEdit.calls.some((call) => call.args[0] === 'commit')).toBe(false)

    const second = await archivedWorkspace()
    expect(
      await prepareArchive({
        root: second.root,
        change: 'auth',
        pullRequest: 5,
        git: second.git,
        gh: second.gh,
        receipts: second.receipts,
        runId: 'run-1',
        token: 'token',
        now: NOW,
        clock: CLOCK,
      }),
    ).toMatchObject({ ok: true })
    await mkdir(join(second.workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(second.workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    let secondCommitted = false
    const twoParents = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(`worktree ${second.workspace}\nbranch refs/heads/automation/impl/auth\n\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (command === 'git' && args[0] === 'commit') {
        secondCommitted = true
        return ok()
      }
      if (command === 'git' && args[0] === 'rev-list') {
        return ok(`${H2} ${H1} ${H3}\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse') {
        return ok(`${secondCommitted ? H2 : H1}\n`)
      }
      if (command === 'git' && args[0] === 'status') {
        return ok(
          ' D openspec/changes/auth/proposal.md\n?? openspec/changes/archive/2026-01-01-auth/proposal.md\n',
        )
      }
      if (command === 'git' && args[0] === 'diff') return ok('')
      if (command === 'git' && args[0] === 'remote') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'ls-tree') {
        const revision = args[4]
        const prefix = args[6] ?? ''
        if (revision === H1 && prefix === 'openspec/changes/auth') {
          return ok('openspec/changes/auth/proposal.md\0')
        }
        return ok('')
      }
      if (command === 'git' && args[0] === 'show') {
        const spec = args[1] ?? ''
        if (spec.endsWith('tasks.md')) return ok('')
        if (spec.endsWith(':openspec/changes/auth/proposal.md')) return ok('Fixes #7\n')
        return failed('no such path')
      }
      return ok()
    })
    const rejectedParents = await commitArchive({
      root: second.root,
      change: 'auth',
      pullRequest: 5,
      git: twoParents,
      gh: second.gh,
      receipts: second.receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(rejectedParents.ok).toBe(false)
    expect(rejectedParents.reason).toMatch(/sole parent/u)
    expect(twoParents.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('rejects a main-spec Purpose edit outside the approved delta synchronization', async () => {
    const before =
      '# Core Specification\n\n## Purpose\nOriginal purpose.\n\n## Requirements\n\n### Requirement: Existing\n\nThe system SHALL stay stable.\n'
    const delta =
      '## ADDED Requirements\n\n### Requirement: New\n\nThe system SHALL add the new behaviour.\n'
    const synced =
      '# Core Specification\n\n## Purpose\nOriginal purpose.\n\n## Requirements\n\n### Requirement: Existing\n\nThe system SHALL stay stable.\n\n### Requirement: New\n\nThe system SHALL add the new behaviour.\n'
    const tampered = synced.replace('Original purpose.', 'A different purpose.')
    const changeFiles = { 'proposal.md': 'Fixes #7\n', 'specs/core/spec.md': delta }
    const archiveBase = 'openspec/changes/archive/2026-01-01-auth'
    const scenario = async (after: string) => {
      const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
        changeFiles,
        mainSpecBefore: before,
        mainSpecAfter: after,
      })
      const tool = implementationTool(
        root,
        { git, gh, openspec: git },
        {
          summaries: () => Promise.resolve({}),
          integrationPass: () => Promise.resolve(true),
        },
        receipts,
      )
      const prepared = await tool.execute(
        { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
        EXEC,
      )
      expect(prepared).toMatchObject({ ok: true })
      await mkdir(join(workspace, archiveBase, 'specs', 'core'), { recursive: true })
      await writeFile(
        join(workspace, archiveBase, 'proposal.md'),
        changeFiles['proposal.md'],
        'utf8',
      )
      await writeFile(join(workspace, archiveBase, 'specs', 'core', 'spec.md'), delta, 'utf8')
      await mkdir(join(workspace, 'openspec', 'specs', 'core'), { recursive: true })
      await writeFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), after, 'utf8')
      state.phase = 'commit'
      const result = (await tool.execute(
        { action: 'archive-commit', change: 'auth', pullRequest: 5, runId: 'run-1', h1: H1 },
        EXEC,
      )) as { ok: boolean; reason?: string; h2?: string }
      return { result, git }
    }
    const rejected = await scenario(tampered)
    expect(rejected.result.ok).toBe(false)
    expect(rejected.result.reason).toMatch(/does not match the synchronization/u)
    expect(rejected.git.calls.some((call) => call.args[0] === 'commit')).toBe(false)
    expect(rejected.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    const accepted = await scenario(synced)
    expect(accepted.result).toMatchObject({ ok: true, h2: H2 })
  })

  it('refuses to publish the archive after the base branch changes from main to develop', async () => {
    let baseRefName = 'main'
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      liveOverride: () => ({ baseRefName }),
    })
    const input = {
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    }
    expect(await prepareArchive(input)).toMatchObject({ ok: true, h1: H1 })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    baseRefName = 'develop'
    const committed = await commitArchive({ ...input, h1: H1 })
    expect(committed.ok).toBe(false)
    if (committed.ok === false) expect(committed.reason).toMatch(/targets "develop"/u)
    expect(git.calls.some((call) => call.args[0] === 'commit')).toBe(false)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
  })

  it('refuses the archive push when a substantive APPROVED review arrives after the local archive commit', async () => {
    let pushReview: (() => void) | undefined
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      onCommit: () => pushReview?.(),
    })
    const input = {
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    }
    expect(await prepareArchive(input)).toMatchObject({ ok: true, h1: H1 })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    pushReview = () => {
      state.reviews.push({
        id: 9,
        author: { login: 'owner' },
        state: 'APPROVED',
        commit: { oid: H1 },
        submittedAt: '2026-01-01T02:30:00.000Z',
        body: 'Please change the implementation before merging.',
      })
    }
    const committed = await commitArchive({ ...input, h1: H1 })
    expect(committed.ok).toBe(false)
    if (committed.ok === false) expect(committed.reason).toMatch(/new remark after approving h1/u)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
  })

  it('refuses restoration with conflicting archive differences and resumes after restart', async () => {
    const { root, workspace, gh, receipts } = await archivedWorkspace()
    const { writeMonitorRecord } = await import('../src/host/state.ts')
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeMonitorRecord(root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: H1,
        h2: H2,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    const conflict = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(`worktree ${workspace}\nbranch refs/heads/automation/impl/auth\n\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${H2}\n`)
      if (command === 'git' && args[0] === 'diff') {
        if (args.includes('--name-status')) {
          return ok(
            'R100\topenspec/changes/auth/proposal.md\topenspec/changes/archive/2026-01-01-auth/proposal.md\n',
          )
        }
        return ok('diff --git a/openspec/specs/core/spec.md b/openspec/specs/core/spec.md\n')
      }
      if (command === 'git' && args[0] === 'apply') return failed('patch does not apply')
      if (command === 'git' && args[0] === 'remote') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'rev-list') return ok(`${H2} ${H1}\n`)
      if (command === 'git' && args[0] === 'ls-tree') {
        const revision = args[4]
        const prefix = args[6] ?? ''
        if (revision === H1 && prefix === 'openspec/changes/auth') {
          return ok('openspec/changes/auth/proposal.md\0')
        }
        if (revision === H2 && prefix === 'openspec/changes/archive') {
          return ok('openspec/changes/archive/2026-01-01-auth/proposal.md\0')
        }
        return ok('')
      }
      if (command === 'git' && args[0] === 'show') {
        const spec = args[1] ?? ''
        if (spec.endsWith(':openspec/changes/auth/proposal.md')) return ok('Fixes #7\n')
        if (spec.endsWith(':openspec/changes/archive/2026-01-01-auth/proposal.md')) {
          return ok('Fixes #7\n')
        }
        return failed('no such path')
      }
      return ok()
    })
    const tool = implementationTool(
      root,
      { git: conflict, gh, openspec: conflict },
      undefined,
      receipts,
    )
    const restored = (await tool.execute(
      { action: 'unarchive', change: 'auth', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(restored.ok).toBe(false)
    expect(restored.reason).toMatch(/could not be restored/u)
    const moves = conflict.calls.filter((call) => call.args[0] === 'mv')
    expect(moves).toHaveLength(2)
    expect(moves[1]?.args).toEqual([
      'mv',
      'openspec/changes/auth',
      'openspec/changes/archive/2026-01-01-auth',
    ])
    expect(conflict.calls.some((call) => call.args[0] === 'push')).toBe(false)
    // The saved archive relationship stays so a later run can resume.
    expect((await readMonitorRecord(root, 5))?.archive?.h2).toBe(H2)
  })

  it('recovers an uncertain archive push without creating a second archive commit', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      pushFailures: 1,
      cleanAfterCommit: true,
    })
    const prepared = await prepareArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(prepared).toMatchObject({ ok: true, h1: H1 })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    const first = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(first.ok).toBe(false)
    expect(first.reason).toMatch(/could not be pushed: network lost/u)
    expect(git.calls.filter((call) => call.args[0] === 'commit')).toHaveLength(1)
    const retried = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(retried).toMatchObject({ ok: true, h2: H2 })
    // The retry reused the exact local H2 commit instead of creating another.
    expect(git.calls.filter((call) => call.args[0] === 'commit')).toHaveLength(1)
    expect((await readMonitorRecord(root, 5))?.archive).toMatchObject({
      change: 'auth',
      h1: H1,
      h2: H2,
    })
    // The remote already carries H2 after an uncertain push: the recovery
    // confirms the journal without pushing again.
    const remote = await archivedWorkspace({ pushFailures: 1, cleanAfterCommit: true })
    await prepareArchive({
      root: remote.root,
      change: 'auth',
      pullRequest: 5,
      git: remote.git,
      gh: remote.gh,
      receipts: remote.receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    await mkdir(join(remote.workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(remote.workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    remote.state.phase = 'commit'
    expect(
      (
        await commitArchive({
          root: remote.root,
          change: 'auth',
          pullRequest: 5,
          git: remote.git,
          gh: remote.gh,
          receipts: remote.receipts,
          runId: 'run-1',
          token: 'token',
          h1: H1,
          now: NOW,
          clock: CLOCK,
        })
      ).ok,
    ).toBe(false)
    remote.state.remoteHead = H2
    const pushesBefore = remote.git.calls.filter((call) => call.args[0] === 'push').length
    const confirmed = await commitArchive({
      root: remote.root,
      change: 'auth',
      pullRequest: 5,
      git: remote.git,
      gh: remote.gh,
      receipts: remote.receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(confirmed).toMatchObject({ ok: true, h2: H2 })
    expect(remote.git.calls.filter((call) => call.args[0] === 'push')).toHaveLength(pushesBefore)
    expect(remote.git.calls.filter((call) => call.args[0] === 'commit')).toHaveLength(1)
  })

  it('resumes a committed restoration after restart without creating another commit', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      pushFailures: 1,
      cleanAfterCommit: true,
    })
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
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'unarchive'
    const first = await unarchiveChange({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(first.ok).toBe(false)
    expect(first.reason).toMatch(/could not be pushed: network lost/u)
    const resumed = await unarchiveChange({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(resumed).toMatchObject({ ok: true, head: H3, resumed: true })
    expect(git.calls.filter((call) => call.args[0] === 'commit')).toHaveLength(1)
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
  })

  it('rejects an unrelated prepared main-spec change under the H1 approval', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      extraStatusLine: ' M openspec/specs/session-retro/spec.md\n',
    })
    expect(
      await prepareArchive({
        root,
        change: 'auth',
        pullRequest: 5,
        git,
        gh,
        receipts,
        runId: 'run-1',
        token: 'token',
        now: NOW,
        clock: CLOCK,
      }),
    ).toMatchObject({ ok: true })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    const committed = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(committed.ok).toBe(false)
    expect(committed.reason).toMatch(/unrelated edits/u)
    expect(git.calls.some((call) => call.args[0] === 'commit' || call.args[0] === 'push')).toBe(
      false,
    )
  })

  it('refuses to publish an arbitrary child archive commit without a recorded intent', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace()
    expect(
      await prepareArchive({
        root,
        change: 'auth',
        pullRequest: 5,
        git,
        gh,
        receipts,
        runId: 'run-1',
        token: 'token',
        now: NOW,
        clock: CLOCK,
      }),
    ).toMatchObject({ ok: true })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.committed = true
    state.phase = 'commit'
    const committed = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(committed.ok).toBe(false)
    expect(committed.reason).toMatch(/no recorded archive publication intent/u)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('does not confirm the archive publication when the remote branch is another commit', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      remoteHeadAfterPush: H3,
    })
    expect(
      await prepareArchive({
        root,
        change: 'auth',
        pullRequest: 5,
        git,
        gh,
        receipts,
        runId: 'run-1',
        token: 'token',
        now: NOW,
        clock: CLOCK,
      }),
    ).toMatchObject({ ok: true })
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.phase = 'commit'
    const committed = await commitArchive({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      h1: H1,
      now: NOW,
      clock: CLOCK,
    })
    expect(committed.ok).toBe(false)
    expect(committed.reason).toMatch(/remote branch/u)
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
    const phases = ((await readJournal(root))?.entries ?? [])
      .filter((entry) => entry.kind === 'publication')
      .map((entry) => entry.phase)
    expect(phases).toEqual(['attempted'])
  })

  it('preserves the archive record when resuming a restoration without recorded intent', async () => {
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      cleanAfterCommit: true,
    })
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
    await mkdir(join(workspace, 'openspec', 'changes', 'auth'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    state.committed = true
    state.phase = 'commit'
    const restored = await unarchiveChange({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(restored.ok).toBe(false)
    expect(restored.reason).toMatch(/no recorded publication intent/u)
    expect(git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    expect((await readMonitorRecord(root, 5))?.archive?.h2).toBe(H2)
  })

  it('restores only the archive spec transition while preserving independent base edits', async () => {
    const before = '# Core\n\n## Purpose\nOriginal.\n\n## Requirements\n'
    const delta =
      '## ADDED Requirements\n\n### Requirement: Auth\n\nThe system SHALL authenticate.\n'
    const after = `${before}\n### Requirement: Auth\n\nThe system SHALL authenticate.\n`
    const baseEdited =
      '# Core\n\n## Purpose\nEdited independently on the base branch.\n\n## Requirements\n\n### Requirement: Auth\n\nThe system SHALL authenticate.\n'
    const restoredSpec =
      '# Core\n\n## Purpose\nEdited independently on the base branch.\n\n## Requirements\n'
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      changeFiles: { 'proposal.md': 'Fixes #7\n', 'specs/core/spec.md': delta },
      mainSpecBefore: before,
      mainSpecAfter: after,
      parentSpec: baseEdited,
      onApply: () => {
        writeFileSync(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), restoredSpec, 'utf8')
      },
    })
    const { writeMonitorRecord } = await import('../src/host/state.ts')
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    await mkdir(join(workspace, 'openspec', 'specs', 'core'), { recursive: true })
    await writeFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), baseEdited, 'utf8')
    await writeMonitorRecord(root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: H1,
        h2: H2,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    state.phase = 'unarchive'
    const restored = await unarchiveChange({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(restored).toMatchObject({ ok: true, head: H3 })
    expect(await readFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), 'utf8')).toBe(
      restoredSpec,
    )
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
  })

  it('resumes a base-edited restoration with the same transition verification', async () => {
    const before = '# Core\n\n## Purpose\nOriginal.\n\n## Requirements\n'
    const delta =
      '## ADDED Requirements\n\n### Requirement: Auth\n\nThe system SHALL authenticate.\n'
    const after = `${before}\n### Requirement: Auth\n\nThe system SHALL authenticate.\n`
    const baseEdited =
      '# Core\n\n## Purpose\nEdited independently on the base branch.\n\n## Requirements\n\n### Requirement: Auth\n\nThe system SHALL authenticate.\n'
    const restoredSpec =
      '# Core\n\n## Purpose\nEdited independently on the base branch.\n\n## Requirements\n'
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      changeFiles: { 'proposal.md': 'Fixes #7\n', 'specs/core/spec.md': delta },
      mainSpecBefore: before,
      mainSpecAfter: after,
      restoredSpec,
      parentSpec: baseEdited,
      onApply: () => {
        writeFileSync(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), restoredSpec, 'utf8')
      },
      pushFailures: 1,
      cleanAfterCommit: true,
    })
    const { writeMonitorRecord } = await import('../src/host/state.ts')
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    await mkdir(join(workspace, 'openspec', 'specs', 'core'), { recursive: true })
    await writeFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), baseEdited, 'utf8')
    await writeMonitorRecord(root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: H1,
        h2: H2,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    state.phase = 'unarchive'
    const first = await unarchiveChange({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(first.ok).toBe(false)
    const resumed = await unarchiveChange({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(resumed).toMatchObject({ ok: true, head: H3, resumed: true })
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
  })

  it('restores one requirement while keeping an independently edited sibling scenario', async () => {
    const header = '# Core\n\n## Purpose\n\nLogin.\n\n## Requirements\n'
    const scenarios = (first: string, second: string): string =>
      `\n### Requirement: Login\n\nThe system SHALL log in.\n\n#### Scenario: first\n\n- **WHEN** credentials are valid\n- **THEN** the result is ${first}\n\n#### Scenario: second\n\n- **WHEN** credentials are valid\n- **THEN** the result is ${second}\n`
    const beforeSpec = `${header}${scenarios('A', 'B')}`
    const afterSpec = `${header}${scenarios('A2', 'B')}`
    const parentSpec = `${header}${scenarios('A2', 'B2')}`
    const restoredSpec = `${header}${scenarios('A', 'B2')}`
    const delta = `## MODIFIED Requirements${scenarios('A2', 'B')}`
    const reverseDiff =
      'diff --git a/openspec/specs/core/spec.md b/openspec/specs/core/spec.md\n--- a/openspec/specs/core/spec.md\n+++ b/openspec/specs/core/spec.md\n@@ -10,1 +10,1 @@\n-- **THEN** the result is A2\n+- **THEN** the result is A\n'
    const { root, workspace, git, gh, receipts, state } = await archivedWorkspace({
      changeFiles: { 'proposal.md': 'Fixes #7\n', 'specs/core/spec.md': delta },
      mainSpecBefore: beforeSpec,
      mainSpecAfter: afterSpec,
      restoredSpec,
      parentSpec,
      onApply: () => {
        writeFileSync(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), restoredSpec, 'utf8')
      },
      pushFailures: 1,
      cleanAfterCommit: true,
      diff: (args) => {
        if (args.includes('--name-status')) return undefined
        if (
          (args[1] === H2 && args[2] === H1) ||
          args[1] === '--cached' ||
          (args[1] === `${H3}^` && args[2] === H3)
        ) {
          return ok(reverseDiff)
        }
        return undefined
      },
    })
    const { writeMonitorRecord } = await import('../src/host/state.ts')
    await mkdir(join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    await mkdir(join(workspace, 'openspec', 'specs', 'core'), { recursive: true })
    await writeFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), parentSpec, 'utf8')
    await writeMonitorRecord(root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: H1,
        h2: H2,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    state.phase = 'unarchive'
    const first = await unarchiveChange({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(first).toMatchObject({ ok: false })
    const resumed = await unarchiveChange({
      root,
      change: 'auth',
      pullRequest: 5,
      git,
      gh,
      receipts,
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    })
    expect(resumed).toMatchObject({ ok: true, head: H3, resumed: true })
    expect(await readFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), 'utf8')).toBe(
      restoredSpec,
    )
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
  })

  it('restores the archive spec transition on real Git with an edited neighboring context line and resumes after the commit', async () => {
    const root = await tempRoot()
    const workspace = changeWorkspacePath(root)
    cleanups.push(async () => {
      await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    await mkdir(workspace, { recursive: true })
    const runGit = (...args: string[]): string =>
      execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim()
    runGit('init')
    runGit('config', 'user.name', 'restore-test')
    runGit('config', 'user.email', 'restore-test@example.test')
    runGit('config', 'core.autocrlf', 'false')
    runGit('checkout', '-b', 'automation/impl/auth')
    await acquireRunLock(root, 'run-1')
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const beforeSpec =
      '# Core\n\n## Purpose\n\nLogin.\n\n## Requirements\n\n### Requirement: Login\n\nThe system SHALL log in.\n\n#### Scenario: first\n\n- **WHEN** credentials are valid\n- **THEN** the result is A\n\n#### Scenario: second\n\n- **WHEN** credentials are valid\n- **THEN** the result is B\n'
    const afterSpec = beforeSpec.replace(
      '- **THEN** the result is A\n',
      '- **THEN** the result is A2\n',
    )
    const baseEdited = afterSpec.replace('#### Scenario: second', '#### Scenario: second renamed')
    const restoredSpec = baseEdited.replace(
      '- **THEN** the result is A2\n',
      '- **THEN** the result is A\n',
    )
    const delta = `## MODIFIED Requirements\n\n### Requirement: Login\n\nThe system SHALL log in.\n\n#### Scenario: first\n\n- **WHEN** credentials are valid\n- **THEN** the result is A2\n\n#### Scenario: second\n\n- **WHEN** credentials are valid\n- **THEN** the result is B\n`
    const write = async (relative: string, content: string): Promise<void> => {
      await mkdir(dirname(join(workspace, relative)), { recursive: true })
      await writeFile(join(workspace, relative), content, 'utf8')
    }
    await write('openspec/changes/auth/proposal.md', 'Fixes #7\n')
    await write('openspec/changes/auth/specs/core/spec.md', delta)
    await write('openspec/specs/core/spec.md', beforeSpec)
    runGit('add', '-A')
    runGit('commit', '-m', 'h1')
    const h1 = runGit('rev-parse', 'HEAD')
    await mkdir(join(workspace, 'openspec', 'changes', 'archive'), { recursive: true })
    renameSync(
      join(workspace, 'openspec', 'changes', 'auth'),
      join(workspace, 'openspec', 'changes', 'archive', '2026-01-01-auth'),
    )
    await writeFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), afterSpec, 'utf8')
    runGit('add', '-A')
    runGit('commit', '-m', 'h2')
    const h2 = runGit('rev-parse', 'HEAD')
    await writeFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), baseEdited, 'utf8')
    runGit('add', '-A')
    runGit('commit', '-m', 'independent base edit beside the archived hunk')
    const { writeMonitorRecord } = await import('../src/host/state.ts')
    await writeMonitorRecord(root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1,
        h2,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    let pushAttempts = 0
    const runner: CommandRunner = {
      async run(command, args, options) {
        if (command !== 'git') return ok()
        if (args[0] === 'worktree' && args[1] === 'list') {
          return ok(`worktree ${workspace}\nbranch refs/heads/automation/impl/auth\n\n`)
        }
        if (args[0] === 'remote' && args[1] === 'get-url') {
          return ok('https://github.com/owner/repo.git\n')
        }
        if (args[0] === 'push') {
          pushAttempts += 1
          return pushAttempts === 1 ? failed('network lost') : ok()
        }
        if (args[0] === 'ls-remote') {
          const head = execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: workspace,
            encoding: 'utf8',
          }).trim()
          return ok(`${head}\trefs/heads/automation/impl/auth\n`)
        }
        try {
          const stdout = execFileSync('git', [...args], {
            cwd: options?.cwd ?? workspace,
            encoding: 'utf8',
          })
          return ok(stdout)
        } catch (error) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: error instanceof Error ? error.message : String(error),
          }
        }
      },
    }
    const io = {
      root,
      change: 'auth',
      pullRequest: 5,
      git: runner,
      gh: new Stub(() => ok()),
      receipts: receiptApi(),
      runId: 'run-1',
      token: 'token',
      now: NOW,
      clock: CLOCK,
    }
    const first = await unarchiveChange(io)
    expect(first.ok).toBe(false)
    expect(first.reason).toMatch(/could not be pushed/u)
    const restoredHead = runGit('rev-parse', 'HEAD')
    expect(restoredHead).not.toBe(h2)
    expect(await readFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), 'utf8')).toBe(
      restoredSpec,
    )
    expect(
      await readFile(join(workspace, 'openspec', 'changes', 'auth', 'proposal.md'), 'utf8'),
    ).toBe('Fixes #7\n')
    expect((await readMonitorRecord(root, 5))?.archive?.h2).toBe(h2)
    const resumed = await unarchiveChange(io)
    expect(resumed).toMatchObject({ ok: true, head: restoredHead, resumed: true })
    expect(pushAttempts).toBe(2)
    expect(await readFile(join(workspace, 'openspec', 'specs', 'core', 'spec.md'), 'utf8')).toBe(
      restoredSpec,
    )
    expect((await readMonitorRecord(root, 5))?.archive).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// 8.5b Status through the tool
// ---------------------------------------------------------------------------

describe('lane status through the tool', () => {
  async function statusTool(
    lanes: Readonly<Record<number, Readonly<Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>>>>,
  ) {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await claimChange(root, 'auth', SHA)
    await writePlan(root, 'auth', {
      files: {
        'proposal.md': 'Fixes #7\n',
        'design.md': '# Design\n',
        'tasks.md': '## Runtime\n- [ ] 1.1 Task\n\n## Tests\n- [ ] 2.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    const tool = implementationTool(root, { git, gh: git, openspec: git }, laneStatusApi(lanes))
    // The dispatch persists the lane-to-worktree assignment status reads back.
    await selectForDispatch(root, 'auth', SHA)
    await tool.execute(
      {
        action: 'dispatch',
        change: 'auth',
        sha: SHA,
        runId: 'run-1',
        lanes: ['Runtime', 'Tests'],
      },
      EXEC,
    )
    await seedAssignmentRuns(root)
    return tool
  }

  async function status(tool: ReturnType<typeof buildImplementationTool>): Promise<{
    reviews: Array<{ unit: string; verdict: string }>
    advance: { done: boolean; stop?: { unit: string; verdict: string } }
  }> {
    return (await tool.execute({ action: 'status', change: 'auth' }, EXEC)) as {
      reviews: Array<{ unit: string; verdict: string }>
      advance: { done: boolean; stop?: { unit: string; verdict: string } }
    }
  }

  it('never passes sections that were not reviewed', async () => {
    const tool = await statusTool({})
    const result = await status(tool)
    expect(result.reviews).toEqual([
      { change: 'auth', unit: 'Runtime', verdict: 'PENDING' },
      { change: 'auth', unit: 'Tests', verdict: 'PENDING' },
    ])
    expect(result.advance.done).toBe(false)
  })

  it('waits on partial coverage and stops on FINDINGS or ERROR', async () => {
    const partial = await status(await statusTool({ 1: { Runtime: 'PASS' } }))
    expect(partial.advance.done).toBe(false)
    expect(partial.advance.stop).toBeUndefined()
    const findings = await status(
      await statusTool({ 1: { Runtime: 'PASS' }, 2: { Tests: 'FINDINGS' } }),
    )
    expect(findings.advance).toMatchObject({
      done: false,
      stop: { unit: 'Tests', verdict: 'FINDINGS' },
    })
    const error = await status(await statusTool({ 1: { Runtime: 'PASS' }, 2: { Tests: 'ERROR' } }))
    expect(error.advance).toMatchObject({ done: false, stop: { unit: 'Tests', verdict: 'ERROR' } })
  })

  it('completes only when every started lane has a current PASS', async () => {
    const all = await status(await statusTool({ 1: { Runtime: 'PASS' }, 2: { Tests: 'PASS' } }))
    expect(all.advance.done).toBe(true)
    expect(all.reviews.map((review) => review.verdict)).toEqual(['PASS', 'PASS'])
  })

  it('reads status from the worktree the dispatch assigned, never the list index', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    await claimChange(root, 'auth', SHA)
    await writePlan(root, 'auth', {
      files: {
        'proposal.md': 'Fixes #7\n',
        'design.md': '# Design\n',
        'tasks.md': '## 1. First\n- [x] 1.1 Done\n\n## 2. Second\n- [ ] 2.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    await selectForDispatch(root, 'auth', SHA)
    const tool = implementationTool(
      root,
      { git, gh: git, openspec: git },
      // The earlier section's worktree passed; the dispatched section's own
      // worktree settled FINDINGS. Reading lane 1 would hide the FINDINGS.
      laneStatusApi({
        1: { '2. Second': 'PASS' },
        2: { '2. Second': 'FINDINGS' },
      }),
    )
    await tool.execute(
      {
        action: 'dispatch',
        change: 'auth',
        sha: SHA,
        runId: 'run-1',
        lanes: ['2. Second'],
      },
      EXEC,
    )
    await seedAssignmentRuns(root)
    const result = (await tool.execute(
      { action: 'status', change: 'auth', lanes: ['2. Second'] },
      EXEC,
    )) as {
      reviews: Array<{ unit: string; verdict: string }>
      advance: { done: boolean; stop?: { unit: string; verdict: string } }
    }
    expect(result.reviews).toEqual([{ change: 'auth', unit: '2. Second', verdict: 'FINDINGS' }])
    expect(result.advance).toMatchObject({
      done: false,
      stop: { unit: '2. Second', verdict: 'FINDINGS' },
    })
  })

  it('never completes a section with the PASS of its earlier checked work', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const change = 'auth'
    const tasks = [
      '## 1. First',
      '',
      '- [x] 1.1 One',
      '',
      '## 2. Second',
      '',
      '- [x] 2.1 Alpha',
      '- [x] 2.2 Beta',
      '- [x] 2.3 Gamma',
      '- [ ] 2.4 Delta',
      '',
    ].join('\n')
    await claimChange(root, change, SHA)
    await writePlan(root, change, {
      files: {
        'proposal.md': 'Fixes #7\n',
        'design.md': '# Design\n',
        'tasks.md': tasks,
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    const dispatchGit = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    // The section is heading 2, so the dispatch assigns `…-lane-auth-2`; status
    // reads that worktree, never the first lane's earlier PASS.
    await selectForDispatch(root, change, SHA)
    await dispatchLanes({
      root,
      change,
      git: dispatchGit,
      sha: SHA,
      lanes: ['2. Second'],
      runId: 'run-1',
      receipts: receiptApi(),
      now: NOW,
      clock: CLOCK,
    })
    await seedAssignmentRuns(root, change)
    const laneWorkspace = join(dirname(root), `${basename(root)}-lane-${change}-2`)
    cleanups.push(async () => {
      await rm(laneWorkspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    const taskFile = join(laneWorkspace, 'openspec', 'changes', change, 'tasks.md')
    await mkdir(dirname(taskFile), { recursive: true })
    await writeFile(taskFile, tasks, 'utf8')
    const settled = (covered: readonly string[], settledAt: string): ReviewSettledEntry[] => [
      {
        session: 'session-1',
        runId: 'run-1',
        change,
        definition: 'task-review',
        unit: 'tasks',
        unitKey: `section:${sectionRecordId('2')}`,
        state: 'settled',
        attempt: 1,
        title: 'Task review',
        verdict: 'PASS',
        findings: 0,
        classes: [],
        covered,
        settledAt,
        since: '2026-12-11T00:00:00.000Z',
      },
    ]
    const reviewsWith = (entries: ReviewSettledEntry[]): ReviewStatusApi => ({
      summaries: () => Promise.resolve({}),
      // Assignment-bound status: a PASS from an earlier checked set is stale
      // once the section's checked task set differs from the reviewed one.
      assignmentStatus: (workspace, request) => {
        const markdown = readFileSync(
          join(workspace, 'openspec', 'changes', change, 'tasks.md'),
          'utf8',
        )
        let inSection = false
        let unchecked = false
        const checked: string[] = []
        for (const line of markdown.split(/\r?\n/u)) {
          if (/^##\s+/u.test(line)) {
            inSection = line.trim() === '## 2. Second'
            continue
          }
          if (!inSection) continue
          const task = /^\s*[-*]\s*\[([ xX])\]\s+\d+(?:\.\d+)*\s+(\S.*?)\s*$/u.exec(line)
          if (task?.[2] === undefined) continue
          if (task[1]?.toLowerCase() === 'x') checked.push(taskIdOf(task[2]))
          else unchecked = true
        }
        const covered = new Set(entries[0]?.covered ?? [])
        const current =
          !unchecked && checked.length === covered.size && checked.every((id) => covered.has(id))
        return Promise.resolve({
          status: current ? ('current-pass' as const) : ('stale' as const),
          current,
          kind: request.kind,
          change,
          worktree: workspace,
          checkedTaskIds: checked,
          ...(current && request.runId !== undefined ? { runId: request.runId } : {}),
          reason: current ? 'current PASS' : 'the checked task set is stale',
        })
      },
    })
    const git = new Stub(() => ok())
    const earlier = implementationTool(
      root,
      { git, gh: git, openspec: git },
      // 2.1-2.3 were reviewed before 2.4 was dispatched: that PASS is not the
      // completion of the new work.
      reviewsWith(
        settled(
          [taskIdOf('Alpha'), taskIdOf('Beta'), taskIdOf('Gamma')],
          '2026-12-12T00:00:00.000Z',
        ),
      ),
    )
    const pending = (await earlier.execute({ action: 'status', change }, EXEC)) as {
      reviews: Array<{ unit: string; verdict: string }>
      advance: { done: boolean }
    }
    expect(pending.reviews).toEqual([{ change, unit: '2. Second', verdict: 'PENDING' }])
    expect(pending.advance.done).toBe(false)

    // With 2.4 checked and its own PASS, the same section completes.
    await writeFile(taskFile, tasks.replace('- [ ] 2.4 Delta', '- [x] 2.4 Delta'), 'utf8')
    const current = implementationTool(
      root,
      { git, gh: git, openspec: git },
      reviewsWith(
        settled(
          [taskIdOf('Alpha'), taskIdOf('Beta'), taskIdOf('Gamma'), taskIdOf('Delta')],
          '2026-12-12T01:00:00.000Z',
        ),
      ),
    )
    const done = (await current.execute({ action: 'status', change }, EXEC)) as {
      reviews: Array<{ unit: string; verdict: string }>
      advance: { done: boolean }
    }
    expect(done.reviews).toEqual([{ change, unit: '2. Second', verdict: 'PASS' }])
    expect(done.advance.done).toBe(true)

    // The old section-only verdict interface is never a fallback: without
    // assignment-bound status the wait refuses instead of accepting an old PASS.
    const fallback = implementationTool(
      root,
      { git, gh: git, openspec: git },
      {
        summaries: () => Promise.resolve({}),
        sectionVerdicts: () =>
          Promise.resolve({ '2. Second': 'PASS' } as Record<string, 'PASS' | 'FINDINGS' | 'ERROR'>),
      },
    )
    await expect(fallback.execute({ action: 'status', change }, EXEC)).rejects.toThrow(
      'assignment-bound verdicts',
    )
  })

  it('binds the lane wait to the recorded dispatch tasks and assignment-aware review status', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const change = 'auth'
    const tasks = [
      '## 1. First',
      '',
      '- [x] 1.1 One',
      '',
      '## 2. Second',
      '',
      '- [x] 2.1 Alpha',
      '- [x] 2.2 Beta',
      '- [x] 2.3 Gamma',
      '- [ ] 2.4 Delta',
      '',
    ].join('\n')
    await claimChange(root, change, SHA)
    await writePlan(root, change, {
      files: {
        'proposal.md': 'Fixes #7\n',
        'design.md': '# Design\n',
        'tasks.md': tasks,
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    const dispatchGit = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    await selectForDispatch(root, change, SHA)
    await dispatchLanes({
      root,
      change,
      git: dispatchGit,
      sha: SHA,
      lanes: ['2. Second'],
      runId: 'run-1',
      receipts: receiptApi(),
      now: NOW,
      clock: CLOCK,
    })
    await seedAssignmentRuns(root, change)
    const laneWorkspace = join(dirname(root), `${basename(root)}-lane-${change}-2`)
    cleanups.push(async () => {
      await rm(laneWorkspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    const calls: Array<Record<string, unknown>> = []
    const bound: ReviewStatusApi = {
      summaries: () => Promise.resolve({}),
      sectionVerdicts: () => Promise.resolve({ '2. Second': 'PASS' }),
      assignmentStatus: (_workspace, request) => {
        calls.push(request as unknown as Record<string, unknown>)
        // The lane task 2.4 was assigned but is still unchecked, so no
        // current assignment PASS exists even though the section has an older
        // portion's PASS.
        return Promise.resolve({
          status: 'stale',
          current: false,
          kind: 'section',
          change,
          worktree: laneWorkspace,
          checkedTaskIds: [taskIdOf('Alpha'), taskIdOf('Beta'), taskIdOf('Gamma')],
          reason:
            'the section checked set differs from the assigned ids or still has unchecked tasks',
        })
      },
    }
    expect(await laneReviews({ root, change, reviews: bound })).toEqual([
      { change, unit: '2. Second', verdict: 'PENDING' },
    ])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      change,
      worktree: laneWorkspace,
      kind: 'section',
      sectionKey: '2',
      headingOrdinal: 2,
      startingRevision: SHA,
      assignedTaskIds: [taskIdOf('Alpha'), taskIdOf('Beta'), taskIdOf('Gamma'), taskIdOf('Delta')],
    })
    // A current PASS that still omits the task assigned at dispatch cannot
    // complete the lane.
    expect(
      await laneReviews({
        root,
        change,
        reviews: {
          ...bound,
          assignmentStatus: () =>
            Promise.resolve({
              status: 'current-pass',
              current: true,
              kind: 'section',
              change,
              worktree: laneWorkspace,
              checkedTaskIds: [taskIdOf('Alpha'), taskIdOf('Beta'), taskIdOf('Gamma')],
              reason: 'current section PASS for the assigned checked set',
            }),
        },
      }),
    ).toEqual([{ change, unit: '2. Second', verdict: 'PENDING' }])
  })

  it('completes a lane with the real assignment status using the assigned task text ids', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const change = 'auth'
    const planned = ['## 1. First', '', '- [ ] 1.1 One', ''].join('\n')
    await claimChange(root, change, SHA)
    await writePlan(root, change, {
      files: {
        'proposal.md': 'Fixes #7\n',
        'design.md': '# Design\n',
        'tasks.md': planned,
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
      },
    })
    const dispatchGit = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      return ok()
    })
    await selectForDispatch(root, change, SHA)
    await dispatchLanes({
      root,
      change,
      git: dispatchGit,
      sha: SHA,
      lanes: ['1. First'],
      runId: 'run-1',
      receipts: receiptApi(),
      now: NOW,
      clock: CLOCK,
    })
    await seedAssignmentRuns(root, change, { 1: 'run-a-0000000a' })
    const laneWorkspace = join(dirname(root), `${basename(root)}-lane-${change}-1`)
    cleanups.push(async () => {
      await rm(laneWorkspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    await mkdir(join(laneWorkspace, 'openspec', 'changes', change), { recursive: true })
    const checkedPlan = ['## 1. First', '', '- [x] 1.1 One', ''].join('\n')
    await writeFile(
      join(laneWorkspace, 'openspec', 'changes', change, 'tasks.md'),
      checkedPlan,
      'utf8',
    )
    await writeFile(
      join(laneWorkspace, 'openspec', 'changes', change, 'proposal.md'),
      '# Proposal\n',
      'utf8',
    )
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: laneWorkspace, encoding: 'utf8' }).trim()
    git('init')
    git('config', 'user.name', 'lane-test')
    git('config', 'user.email', 'lane-test@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    // The dispatch stub pinned a synthetic target hash; bind the real lane
    // history to the recorded assignment so the start revision is an ancestor.
    const laneHead = git('rev-parse', 'HEAD')
    for (const stateFile of [
      journalFile(root),
      join(stateDirectory(root), 'implementation', `${change}.json`),
    ]) {
      const text = await readFile(stateFile, 'utf8')
      await writeFile(stateFile, text.replaceAll(SHA, laneHead), 'utf8')
    }
    const specDigest = (await currentSpecDigest(laneWorkspace, change)) as string
    const tree = await reviewInputTree(
      laneWorkspace,
      { dir: join(laneWorkspace, 'openspec', 'changes', change) },
      defaultGit,
      AbortSignal.timeout(10_000),
    )
    const section = {
      key: '1',
      title: '1. First',
      headingOrdinal: 1,
      recordId: sectionRecordId('1'),
      covered: [{ id: taskIdOf('One'), number: '1.1', text: 'One' }],
      unchecked: [],
    }
    const digest = sectionReviewDigest(section, specDigest, tree)
    const recordPath = join(
      laneWorkspace,
      '.dsh',
      'workflows',
      'records',
      'task-review',
      change,
      'tasks',
      `${section.recordId}.json`,
    )
    await mkdir(join(recordPath, '..'), { recursive: true })
    await writeFile(
      recordPath,
      `${JSON.stringify(
        {
          definition: 'task-review',
          rule: 'task-review',
          change,
          phase: 'task',
          scope: 'task',
          taskId: section.recordId,
          section: section.key,
          sectionTitle: section.title,
          headingOrdinal: 1,
          taskIds: [taskIdOf('One')],
          reviewedTasks: section.covered,
          workspace: laneWorkspace,
          reviewedWorktree: laneWorkspace,
          reviewedRevision: digest,
          digest,
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          reviewer: 'reviewer',
          session: 'session-1',
          runId: 'run-a-0000000a',
          time: '2026-01-01T00:00:00.000Z',
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    const definitions = loadShippedDefinitions()
    const reviews: ReviewStatusApi = {
      summaries: () => Promise.resolve({}),
      sectionVerdicts: () => Promise.resolve({}),
      assignmentStatus: (workspace, request) =>
        assignmentReviewStatus(workspace, request, {
          runGit: defaultGit,
          definitions,
        }),
    }
    expect(await laneReviews({ root, change, reviews })).toEqual([
      { change, unit: '1. First', verdict: 'PASS' },
    ])
  }, 120_000)
})

// ---------------------------------------------------------------------------
// 8.6 Release planning
// ---------------------------------------------------------------------------

function releaseSharedStub(input: {
  readonly head?: string
  readonly headEqualsBase?: boolean
  readonly headVersion?: string
  readonly baseVersion?: string
  readonly commits?: ReadonlyArray<{
    readonly sha: string
    readonly subject: string
    readonly body?: string
  }>
  readonly archived?: ReadonlyArray<{
    readonly directory: string
    readonly proposal: string
    readonly specs?: Readonly<Record<string, string>>
    readonly fixes?: readonly number[]
    readonly design?: string
    readonly tasks?: string
  }>
  readonly merged?: readonly unknown[]
  readonly open?: readonly unknown[]
  readonly releases?: readonly unknown[]
  readonly labels?: readonly unknown[]
  readonly prepareResult?: CommandResult
  readonly preparedStatus?: CommandResult
  readonly preparedSetupVersion?: string
  readonly validationResult?: CommandResult
  /** Existing release branch starts behind the target until a normal merge. */
  readonly staleReleaseBranch?: boolean
  /** Name of the open existing release branch when it differs from the new version. */
  readonly releaseBranch?: string
  /** Whether release-prepare leaves version files dirty. */
  readonly prepareWrites?: boolean
}): Stub {
  const base = 'b0'.repeat(20)
  const head = input.head ?? SHA
  const committedHead = 'c3'.repeat(20)
  const mergeHead = 'e8'.repeat(20)
  const baseVersion = input.baseVersion ?? '1.2.3'
  const headVersion = input.headVersion ?? '1.2.3'
  const archived = input.archived ?? []
  let prepared = false
  let dirty = false
  let preparedVersion: string | undefined
  let currentHead = input.staleReleaseBranch === true ? 'f0'.repeat(20) : head
  let mergedTarget = false
  let viewNumber = 45
  let viewTitle = 'Release v1.2.4'
  let viewBody = 'Release batch\n'
  let viewBranch = input.releaseBranch ?? 'automation/release/1.2.4'
  const changeName = (directory: string): string =>
    (directory.split('/').pop() ?? directory).replace(/^\d{4}-\d{2}-\d{2}-/u, '')
  const fixesOf = (proposal: string): number[] => {
    const issues: number[] = []
    for (const line of proposal.split(/\r?\n/u)) {
      const match = /^Fixes #(\d+)$/u.exec(line.trim())
      if (match?.[1] !== undefined) issues.push(Number(match[1]))
    }
    return [...new Set(issues)]
  }
  const window = {
    from: 'v1.2.3',
    to: input.headEqualsBase === true ? base : head,
    changes: archived.map((entry) => ({
      name: changeName(entry.directory),
      date: '',
      changePath: entry.directory,
      fixes: entry.fixes ?? fixesOf(entry.proposal),
    })),
    issues: [...new Set(archived.flatMap((entry) => entry.fixes ?? fixesOf(entry.proposal)))]
      .sort((left, right) => left - right)
      .map((issue) => ({
        issue,
        change: changeName(
          archived.find((entry) => (entry.fixes ?? fixesOf(entry.proposal)).includes(issue))
            ?.directory ?? '',
        ),
        date: '',
        changePath:
          archived.find((entry) => (entry.fixes ?? fixesOf(entry.proposal)).includes(issue))
            ?.directory ?? '',
        alsoNamedBy: [],
      })),
  }
  return new Stub((command, args) => {
    if (command === process.execPath) {
      if (args[0]?.replaceAll('\\', '/').endsWith('scripts/release-window.ts')) {
        return ok(JSON.stringify(window))
      }
      if (args[0]?.replaceAll('\\', '/').endsWith('scripts/release-prepare.ts')) {
        prepared = true
        dirty = input.prepareWrites !== false
        const versionIndex = args.indexOf('--version')
        preparedVersion = versionIndex >= 0 ? args[versionIndex + 1] : undefined
        return input.prepareResult ?? ok()
      }
      return ok()
    }
    if (
      command === 'pnpm' ||
      command === 'pnpm.cmd' ||
      (/cmd(?:\.exe)?$/iu.test(command) && args.join(' ').includes('validate'))
    ) {
      return input.validationResult ?? ok()
    }
    if (command === 'gh' && args[0] === 'api') {
      const endpoint = args.at(-1) ?? ''
      if (endpoint.includes('/releases')) {
        const releases = (
          input.releases ?? [
            {
              tagName: 'v1.2.3',
              isDraft: false,
              isPrerelease: false,
              publishedAt: '2026-01-10T00:00:00Z',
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
        const normalize = (entry: unknown): Record<string, unknown> =>
          typeof entry === 'object' && entry !== null && !Array.isArray(entry)
            ? {
                baseRefName: 'main',
                title: `Pull request ${String((entry as { number?: unknown }).number)}`,
                body: '',
                author: { login: 'app/dsh-agent', id: 4242 },
                headRepositoryOwner: { login: 'owner' },
                ...(entry as Record<string, unknown>),
              }
            : {}
        return ok(
          JSON.stringify([
            (merged ? (input.merged ?? []) : (input.open ?? [])).map(normalize).map((record) => {
              const author = (record['author'] ?? {}) as Record<string, unknown>
              const owner = (record['headRepositoryOwner'] ?? {}) as Record<string, unknown>
              const mergeCommit = record['mergeCommit'] as Record<string, unknown> | undefined
              return {
                number: record['number'],
                title: record['title'],
                body: record['body'],
                merged_at: '2026-01-10T00:00:00Z',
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
        const number = Number(issueMatch[1])
        const defaultLabels = [
          ...new Set(archived.flatMap((entry) => entry.fixes ?? fixesOf(entry.proposal))),
        ].map((issue) => ({ number: issue, labels: [] }))
        const source = input.labels ?? defaultLabels
        const found = source.find(
          (entry) =>
            typeof entry === 'object' &&
            entry !== null &&
            (entry as { number?: unknown }).number === number,
        )
        return found === undefined ? failed('missing') : ok(JSON.stringify(found))
      }
      return ok('[]')
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      if (args.includes('merged')) return ok(JSON.stringify(input.merged ?? []))
      return ok(JSON.stringify(input.open ?? []))
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      viewNumber = 88
      viewTitle = args[args.indexOf('--title') + 1] ?? viewTitle
      viewBody = args[args.indexOf('--body') + 1] ?? viewBody
      viewBranch = args[args.indexOf('--head') + 1] ?? viewBranch
      return ok('https://github.com/owner/repo/pull/88\n')
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'edit') {
      viewTitle = args[args.indexOf('--title') + 1] ?? viewTitle
      viewBody = args[args.indexOf('--body') + 1] ?? viewBody
      return ok()
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
      viewNumber = Number(args[2]) || viewNumber
      return ok(
        JSON.stringify({
          number: viewNumber,
          title: viewTitle,
          body: viewBody,
          state: 'OPEN',
          headRefName: viewBranch,
          baseRefName: 'main',
          author: { login: 'app/dsh-agent', id: 4242 },
          headRepositoryOwner: { login: 'owner' },
          headRefOid: currentHead,
          url: `https://github.com/owner/repo/pull/${String(viewNumber)}`,
        }),
      )
    }
    if (command === 'gh' && args[0] === 'release' && args[1] === 'list') {
      return ok(
        JSON.stringify(
          input.releases ?? [
            {
              tagName: 'v1.2.3',
              isDraft: false,
              isPrerelease: false,
              publishedAt: '2026-01-10T00:00:00Z',
            },
          ],
        ),
      )
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') {
      const defaultLabels = [
        ...new Set(archived.flatMap((entry) => entry.fixes ?? fixesOf(entry.proposal))),
      ].map((issue) => ({ number: issue, labels: [] }))
      return ok(JSON.stringify(input.labels ?? defaultLabels))
    }
    if (command === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
    }
    if (command === 'git' && args[0] === 'fetch') return ok()
    if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
      return ok('https://github.com/owner/repo.git\n')
    }
    if (command === 'git' && args[0] === 'rev-parse') {
      if (args[1] === '--abbrev-ref')
        return ok(`${input.releaseBranch ?? 'automation/release/1.2.4'}\n`)
      if (args[1] === 'origin/main') {
        return ok(`${input.headEqualsBase === true ? base : head}\n`)
      }
      if ((args[1] ?? '').startsWith('refs/tags/')) return ok(`${base}\n`)
      if (args[1] === 'HEAD') return ok(`${currentHead}\n`)
      if ((args[1] ?? '').endsWith('^{tree}')) return ok(`${'e7'.repeat(20)}\n`)
      return ok(`${currentHead}\n`)
    }
    if (command === 'git' && args[0] === 'merge' && args.includes('--no-edit')) {
      if (input.staleReleaseBranch === true) {
        mergedTarget = true
        currentHead = mergeHead
      }
      return ok()
    }
    if (command === 'git' && args[0] === 'merge-base') {
      if (input.staleReleaseBranch === true && args[1] === '--is-ancestor' && args[2] === head) {
        const revision = args[3]
        if (revision === 'HEAD') return mergedTarget ? ok() : { ...failed('not an ancestor') }
        if (revision === mergeHead || revision === currentHead) {
          return mergedTarget ? ok() : { ...failed('not an ancestor') }
        }
      }
      return ok()
    }
    if (command === 'git' && args[0] === 'tag') return ok('v1.2.3\n')
    if (command === 'git' && args[0] === 'ls-tree') {
      const path = args.at(-1) ?? ''
      const listed = archived.flatMap((entry) => [
        `${entry.directory}/proposal.md`,
        ...Object.keys(entry.specs ?? {}).map((name) => `${entry.directory}/${name}`),
      ])
      return ok(
        listed
          .filter((entry) => entry.startsWith(path))
          .map((entry) => `${entry}\n`)
          .join(''),
      )
    }
    if (command === 'git' && args[0] === 'show') {
      const spec = args[1] ?? ''
      const separator = spec.indexOf(':')
      const revision = spec.slice(0, separator)
      const path = spec.slice(separator + 1)
      if (path === 'package.json' || path === 'packages/setup/package.json') {
        const baselineRevision = revision === base || revision === 'v1.2.3'
        const publishedHead = revision === head
        const version = baselineRevision
          ? baseVersion
          : preparedVersion === undefined || publishedHead
            ? headVersion
            : path === 'packages/setup/package.json'
              ? (input.preparedSetupVersion ?? preparedVersion)
              : preparedVersion
        return ok(JSON.stringify({ version }))
      }
      for (const entry of archived) {
        if (path === `${entry.directory}/proposal.md`) return ok(entry.proposal)
        if (path === `${entry.directory}/design.md`) return ok(entry.design ?? '# Design\n')
        if (path === `${entry.directory}/tasks.md`) return ok(entry.tasks ?? '- [x] 1.1 Done\n')
        for (const [name, body] of Object.entries(entry.specs ?? {})) {
          if (path === `${entry.directory}/${name}`) return ok(body)
        }
      }
      if (path.endsWith('/design.md')) return ok('# Design\n')
      if (path.endsWith('/tasks.md')) return ok('- [x] 1.1 Done\n')
      return failed('no such path')
    }
    if (command === 'git' && args[0] === 'log') {
      if (args.includes('--diff-filter=A')) {
        return ok(archived.map((entry) => `\n${entry.directory}/proposal.md\n`).join(''))
      }
      const withBody = (args[1] ?? '').includes('%b')
      return ok(
        (input.commits ?? [])
          .map(
            (commit) =>
              `${commit.sha}\u001f${withBody ? (commit.body ?? '') : commit.subject}\u001e\n`,
          )
          .join(''),
      )
    }
    if (command === 'git' && args[0] === 'diff') return ok('')
    if (command === 'git' && args[0] === 'status') {
      if (prepared && input.preparedStatus !== undefined) return input.preparedStatus
      return ok(prepared && dirty ? ' M package.json\n M packages/setup/package.json\n' : '')
    }
    if (command === 'git' && args[0] === 'add') return ok()
    if (command === 'git' && args[0] === 'commit') {
      dirty = false
      prepared = false
      currentHead = committedHead
      return ok()
    }
    if (command === 'git' && args[0] === 'push') return ok()
    if (command === 'git' && args[0] === 'ls-remote') {
      return ok(`${currentHead}\trefs/heads/${viewBranch}\n`)
    }
    if (command === 'git' && args[0] === 'grep') return failed()
    return ok()
  })
}

const RELEASE_DIRECT = { sha: 'd5'.repeat(20), subject: 'docs: describe the daily release' }

const CONFIRMED_RELEASE_MERGE = {
  number: 17,
  headRefName: 'automation/impl/auth',
  baseRefName: 'main',
  mergeCommit: { oid: RELEASE_DIRECT.sha },
  title: 'Implement auth',
  body: '',
  author: { login: 'app/dsh-agent', id: 4242 },
  headRepositoryOwner: { login: 'owner' },
}

const AUTH_RELEASE_ARCHIVE = {
  directory: 'openspec/changes/archive/2026-12-01-auth',
  proposal: '# Proposal\n\nFixes #7\n',
  specs: {
    'specs/auth/spec.md': '## ADDED Requirements\n\n',
  },
}

async function bindReleaseIdentity(root: string): Promise<void> {
  await writeIdentity(root, {
    appLogin: 'dsh-agent[bot]',
    appAccountId: 4242,
    ownerLogin: 'owner',
    monitorLogin: 'dsh-agent[bot]',
  })
}

describe('release planning', () => {
  it('uses the shared planner for planRelease and backlog_implementation release', async () => {
    const root = await tempRoot()
    const stub = releaseSharedStub({ commits: [RELEASE_DIRECT] })
    const plan = await planRelease({ root, git: stub, gh: stub, token: 'token', now: NOW })
    const window = await planReleaseWindow({
      root,
      git: stub,
      gh: stub,
      token: 'token',
      runner: stub,
    })
    expect(plan.action).toBe(window.decision === 'planned' ? 'open' : 'stop')
    expect(plan).toMatchObject({
      action: 'open',
      bump: window.bump,
      version: window.version,
      merged: [],
      baseline: window.baseline,
      classification: window.classification,
      issues: window.issues,
      excludedIssues: window.excludedIssues,
    })
    expect(window).toMatchObject({ decision: 'planned', bump: 'patch', version: '1.2.4' })
    expect(plan.reason).toBe(window.reason)
    const tool = implementationTool(root, { git: stub, gh: stub, openspec: stub })
    const viaTool = (await tool.execute({ action: 'release' }, EXEC)) as {
      action: string
      bump?: string
      version?: string
      baseline?: unknown
      classification?: string
      issues?: number[]
    }
    expect(viaTool).toMatchObject({
      action: 'open',
      bump: window.bump,
      version: window.version,
      baseline: window.baseline,
      classification: window.classification,
      issues: window.issues,
    })
  })

  it('keeps a dependency-only patch candidate out of implementation release requests', async () => {
    const root = await tempRoot()
    const dependency = 'a7'.repeat(20)
    const stub = releaseSharedStub({
      commits: [
        { sha: dependency, subject: 'chore(deps): update plugin dependencies — 2026-12-14' },
      ],
      merged: [
        {
          number: 42,
          headRefName: 'automation/dependencies/2026-12-14',
          mergeCommit: { oid: dependency },
          title: 'chore(deps): update plugin dependencies — 2026-12-14',
          body: '',
        },
      ],
    })
    const plan = await planRelease({ root, git: stub, gh: stub, token: 'token', now: NOW })
    expect(plan).toMatchObject({
      action: 'none',
      merged: [],
      bump: 'patch',
      version: '1.2.4',
      classification: 'maintenance',
    })
    const window = await planReleaseWindow({
      root,
      git: stub,
      gh: stub,
      token: 'token',
      runner: stub,
    })
    expect(window).toMatchObject({
      decision: 'planned',
      bump: 'patch',
      version: '1.2.4',
      dependencyOnly: true,
    })
    const tool = implementationTool(root, { git: stub, gh: stub, openspec: stub })
    const viaTool = (await tool.execute({ action: 'release' }, EXEC)) as {
      action: string
      merged: number[]
    }
    expect(viaTool).toMatchObject({ action: 'none', merged: [] })
  })

  it('returns none when origin/main equals the published release', async () => {
    const root = await tempRoot()
    const stub = releaseSharedStub({ headEqualsBase: true })
    const plan = await planRelease({ root, git: stub, gh: stub, token: 'token', now: NOW })
    expect(plan).toMatchObject({ action: 'none', merged: [] })
    const window = await planReleaseWindow({
      root,
      git: stub,
      gh: stub,
      token: 'token',
      runner: stub,
    })
    expect(window.decision).toBe('no_changes')
  })

  it('shares minor and breaking classification with the archived planner', async () => {
    const root = await tempRoot()
    const feature = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n',
          fixes: [7],
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- a new requirement\n' },
        },
      ],
    })
    expect(
      await planRelease({ root, git: feature, gh: feature, token: 'token', now: NOW }),
    ).toMatchObject({ action: 'open', bump: 'minor', version: '1.3.0' })
    const emptyTemplate = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\n### New Capabilities\n\n',
          specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n' },
        },
      ],
    })
    expect(
      await planRelease({ root, git: emptyTemplate, gh: emptyTemplate, token: 'token', now: NOW }),
    ).toMatchObject({ action: 'open', bump: 'patch', version: '1.2.4' })
    const removal = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #7\n',
          fixes: [7],
          specs: { 'specs/core/spec.md': '## REMOVED Requirements\n\n- the old requirement\n' },
        },
      ],
    })
    const stopped = await planRelease({
      root,
      git: removal,
      gh: removal,
      token: 'token',
      now: NOW,
    })
    expect(stopped.action).toBe('stop')
    expect(stopped.major).toContain('removed requirement')
  })

  it.each([
    [
      'a multiline compatibility concern in a commit body',
      {
        commits: [
          {
            sha: RELEASE_DIRECT.sha,
            subject: 'feat: extend CLI',
            body: 'Unresolved compatibility concern:\nLegacy clients will fail.',
          },
        ],
      },
      'Legacy clients will fail.',
    ],
    [
      'a multiline Markdown compatibility concern in an archived proposal',
      {
        commits: [RELEASE_DIRECT],
        archived: [
          {
            directory: 'openspec/changes/archive/2026-12-22-alpha',
            proposal:
              '# Proposal\n\n## What Changes\n\n- **Unresolved compatibility concern:**\n  Legacy clients will fail.\n',
            specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
          },
        ],
      },
      'Legacy clients will fail.',
    ],
    [
      'a breaking declaration in an archived design',
      {
        commits: [RELEASE_DIRECT],
        archived: [
          {
            directory: 'openspec/changes/archive/2026-12-22-alpha',
            proposal: '# Proposal\n\n## What Changes\n\n- the new export API\n',
            design:
              '# Design\n\n## Risks / Trade-offs\n\n- **BREAKING CHANGE:** The legacy export API has been removed.\n',
            specs: { 'specs/core/spec.md': '## ADDED Requirements\n\n- the new API\n' },
          },
        ],
      },
      'alpha declares a breaking change',
    ],
  ] as const)(
    'stops shipped backlog_implementation release on %s',
    async (_label, input, expected) => {
      const root = await tempRoot()
      const stub = releaseSharedStub(input)
      const tool = implementationTool(root, { git: stub, gh: stub, openspec: stub })
      const result = (await tool.execute({ action: 'release' }, EXEC)) as {
        action: string
        reason: string
        classification: string
      }
      expect(result.action).toBe('stop')
      expect(result.classification).toBe('breaking')
      expect(result.reason).toContain(expected)
    },
  )

  it('excludes open implementation pull requests and defers for a competing release pull request', async () => {
    const root = await tempRoot()
    const open = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      open: [{ number: 60, headRefName: 'automation/impl/beta' }],
    })
    const planned = await planRelease({ root, git: open, gh: open, token: 'token', now: NOW })
    expect(planned.action).toBe('open')
    expect(planned.deferred).toBeUndefined()
    const competing = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      open: [{ number: 52, headRefName: 'automation/release/1.2.4' }],
    })
    const deferred = await planRelease({
      root,
      git: competing,
      gh: competing,
      token: 'token',
      now: NOW,
    })
    expect(deferred).toMatchObject({
      action: 'update',
      deferred: true,
      competingReleasePullRequest: 52,
    })
  })

  it('rejects open-release while daily releases are enabled before any write', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const stub = releaseSharedStub({ commits: [RELEASE_DIRECT] })
    const config = parseBacklogConfig(
      JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }),
      root,
    )
    const opened = await openReleasePullRequest({
      root,
      config,
      version: '1.2.4',
      body: 'Release batch',
      git: stub,
      gh: stub,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(opened.ok).toBe(false)
    expect(opened.reason).toContain('daily release job is enabled')
    expect(
      stub.calls.some(
        (call) =>
          call.command === process.execPath ||
          (call.command === 'git' && ['commit', 'push', 'add'].includes(call.args[0] ?? '')) ||
          (call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'create'),
      ),
    ).toBe(false)
  })

  it('keeps the owner-controlled release pull request path while daily releases are disabled', async () => {
    const root = await tempRoot()
    await bindReleaseIdentity(root)
    await acquireRunLock(root, 'run-1')
    const stub = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [AUTH_RELEASE_ARCHIVE],
    })
    const opened = await openReleasePullRequest({
      root,
      config: configAt(root),
      version: '1.2.4',
      body: 'Release batch',
      git: stub,
      gh: stub,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(opened).toMatchObject({ ok: true, number: 88 })
    const prepareCall = stub.calls.find(
      (call) =>
        call.command === process.execPath &&
        (call.args[0] ?? '').replaceAll('\\', '/').endsWith('scripts/release-prepare.ts'),
    )
    expect(prepareCall?.args).toEqual(
      expect.arrayContaining(['--version', '1.2.4', '--from', 'v1.2.3']),
    )
    expect(prepareCall?.timeoutMs).toBe(RELEASE_TIMEOUT_MS)
    expect(RELEASE_TIMEOUT_MS).toBeGreaterThanOrEqual(800_000)
    const validateCall = stub.calls.find(
      (call) => call.command !== process.execPath && call.args.join(' ').includes('validate'),
    )
    expect(validateCall?.timeoutMs).toBe(RELEASE_TIMEOUT_MS)
    expect(
      stub.calls.some(
        (call) =>
          call.command === process.execPath &&
          (call.args[0] ?? '').replaceAll('\\', '/').endsWith('scripts/release-prepare.ts'),
      ),
    ).toBe(true)
    expect(
      stub.calls.some(
        (call) =>
          call.command === 'git' &&
          call.args[0] === 'commit' &&
          call.args.includes('Release v1.2.4'),
      ),
    ).toBe(true)
    expect(
      stub.calls.filter((call) => call.command === 'git' && call.args[0] === 'push'),
    ).toHaveLength(1)
  })

  it('propagates the release timeout and cancellation signal through the owner release path', async () => {
    const root = await tempRoot()
    await bindReleaseIdentity(root)
    await acquireRunLock(root, 'run-1')
    const base = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [AUTH_RELEASE_ARCHIVE],
    })
    const controller = new AbortController()
    const longCalls: Array<{
      readonly args: readonly string[]
      readonly timeoutMs?: number
      readonly signal?: AbortSignal
    }> = []
    const isValidate = (command: string, args: readonly string[]): boolean =>
      command !== process.execPath && args.join(' ').includes('validate')
    const isPrepare = (command: string, args: readonly string[]): boolean =>
      command === process.execPath &&
      args.some((arg) => arg.replaceAll('\\', '/').endsWith('scripts/release-prepare.ts'))
    const git: CommandRunner = {
      run(command, args, options) {
        if (isPrepare(command, args) || isValidate(command, args)) {
          longCalls.push({
            args: [...args],
            ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
            ...(options?.signal === undefined ? {} : { signal: options.signal }),
          })
        }
        if (isValidate(command, args)) {
          controller.abort()
          return Promise.resolve(failed('validation cancelled'))
        }
        return base.run(command, args, options)
      },
    }
    const opened = await openReleasePullRequest({
      root,
      config: configAt(root),
      version: '1.2.4',
      body: 'Release batch',
      git,
      gh: base,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
      signal: controller.signal,
    })
    expect(opened.ok).toBe(false)
    expect(opened.reason).toContain('validation cancelled')
    expect(longCalls).toHaveLength(2)
    expect(longCalls.every((call) => call.timeoutMs === RELEASE_TIMEOUT_MS)).toBe(true)
    expect(longCalls.every((call) => call.signal === controller.signal)).toBe(true)
    expect(longCalls.some((call) => call.args.join(' ').includes('validate'))).toBe(true)
    expect(
      base.calls.some(
        (call) =>
          (call.command === 'git' && ['add', 'commit', 'push'].includes(call.args[0] ?? '')) ||
          (call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'create'),
      ),
    ).toBe(false)
    expect(await readCheckoutLock(root)).toMatchObject({ runId: 'run-1', job: 'implementation' })
  })

  it('refuses owner release preparation when scripts/release-prepare.ts fails', async () => {
    const root = await tempRoot()
    await bindReleaseIdentity(root)
    await acquireRunLock(root, 'run-1')
    const stub = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [AUTH_RELEASE_ARCHIVE],
      prepareResult: failed('release-prepare: invalid workspace state'),
    })
    const opened = await openReleasePullRequest({
      root,
      config: configAt(root),
      version: '1.2.4',
      body: 'Release batch',
      git: stub,
      gh: stub,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(opened.ok).toBe(false)
    expect(opened.reason).toMatch(
      /release preparation failed: release-prepare: invalid workspace state/u,
    )
    expect(stub.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('refuses the owner release path without a confirmed app-authored implementation merge', async () => {
    const root = await tempRoot()
    await bindReleaseIdentity(root)
    await acquireRunLock(root, 'run-1')
    const foreign = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [
        {
          ...CONFIRMED_RELEASE_MERGE,
          author: { login: 'owner', id: 7 },
        },
      ],
    })
    const refused = await openReleasePullRequest({
      root,
      config: configAt(root),
      version: '1.2.4',
      body: 'Release batch',
      git: foreign,
      gh: foreign,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(refused.ok).toBe(false)
    expect(refused.reason).toMatch(/no confirmed app-authored implementation merge/u)
    expect(
      foreign.calls.some(
        (call) =>
          (call.command === process.execPath &&
            (call.args[0] ?? '').replaceAll('\\', '/').endsWith('scripts/release-prepare.ts')) ||
          (call.command === 'git' && ['add', 'commit', 'push'].includes(call.args[0] ?? '')),
      ),
    ).toBe(false)
  })

  it('refuses to publish a prepared release whose setup version differs or validation fails', async () => {
    const mismatchRoot = await tempRoot()
    await bindReleaseIdentity(mismatchRoot)
    await acquireRunLock(mismatchRoot, 'run-1')
    const mismatch = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [AUTH_RELEASE_ARCHIVE],
      preparedSetupVersion: '1.2.3',
    })
    const wrongVersion = await openReleasePullRequest({
      root: mismatchRoot,
      config: configAt(mismatchRoot),
      version: '1.2.4',
      body: 'Release batch',
      git: mismatch,
      gh: mismatch,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(wrongVersion.ok).toBe(false)
    expect(wrongVersion.reason).toMatch(/packages\/setup\/package\.json/u)
    expect(
      mismatch.calls.some(
        (call) => call.args[0] === 'push' || (call.args[0] === 'pr' && call.args[1] === 'create'),
      ),
    ).toBe(false)

    const invalidRoot = await tempRoot()
    await bindReleaseIdentity(invalidRoot)
    await acquireRunLock(invalidRoot, 'run-1')
    const invalid = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [AUTH_RELEASE_ARCHIVE],
      validationResult: failed('validation exploded'),
    })
    const refused = await openReleasePullRequest({
      root: invalidRoot,
      config: configAt(invalidRoot),
      version: '1.2.4',
      body: 'Release batch',
      git: invalid,
      gh: invalid,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(refused.ok).toBe(false)
    expect(refused.reason).toMatch(/validation/u)
    expect(invalid.calls.some((call) => call.args[0] === 'commit' || call.args[0] === 'push')).toBe(
      false,
    )
  })

  it('stages only prepared release files and fails closed on an unreadable status', async () => {
    const extraRoot = await tempRoot()
    await bindReleaseIdentity(extraRoot)
    await acquireRunLock(extraRoot, 'run-1')
    const extra = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [AUTH_RELEASE_ARCHIVE],
      preparedStatus: ok(' M package.json\n M packages/setup/package.json\n?? unrelated.txt\n'),
    })
    const rejected = await openReleasePullRequest({
      root: extraRoot,
      config: configAt(extraRoot),
      version: '1.2.4',
      body: 'Release batch',
      git: extra,
      gh: extra,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(rejected.ok).toBe(false)
    expect(rejected.reason).toMatch(/unrelated path unrelated\.txt/u)
    expect(extra.calls.some((call) => call.args[0] === 'commit' || call.args[0] === 'push')).toBe(
      false,
    )

    const brokenRoot = await tempRoot()
    await bindReleaseIdentity(brokenRoot)
    await acquireRunLock(brokenRoot, 'run-1')
    const broken = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [AUTH_RELEASE_ARCHIVE],
      preparedStatus: failed('status exploded'),
    })
    const failedStatus = await openReleasePullRequest({
      root: brokenRoot,
      config: configAt(brokenRoot),
      version: '1.2.4',
      body: 'Release batch',
      git: broken,
      gh: broken,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(failedStatus.ok).toBe(false)
    expect(failedStatus.reason).toMatch(/status could not be read/u)
    expect(broken.calls.some((call) => call.args[0] === 'commit' || call.args[0] === 'push')).toBe(
      false,
    )
  })

  it('stops a removed requirement or missing declared delta before preparing any version', async () => {
    const removalRoot = await tempRoot()
    await bindReleaseIdentity(removalRoot)
    await acquireRunLock(removalRoot, 'run-1')
    const removal = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\nFixes #9\n',
          specs: {
            'specs/core/spec.md':
              '## ADDED Requirements\n\n### Requirement: New\n\nText.\n\n## REMOVED Requirements\n\n',
            'specs/other/spec.md': '## REMOVED Requirements\n\n### Requirement: Old\n\nRemoved.\n',
          },
        },
        AUTH_RELEASE_ARCHIVE,
      ],
    })
    const stopped = await openReleasePullRequest({
      root: removalRoot,
      config: configAt(removalRoot),
      version: '1.2.4',
      body: 'Release batch',
      git: removal,
      gh: removal,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(stopped.ok).toBe(false)
    expect(stopped.reason).toMatch(/stop/u)
    expect(
      removal.calls.some(
        (call) =>
          call.command === process.execPath &&
          (call.args[0] ?? '').replaceAll('\\', '/').endsWith('scripts/release-prepare.ts'),
      ),
    ).toBe(false)
    expect(removal.calls.some((call) => call.args[0] === 'add' || call.args[0] === 'commit')).toBe(
      false,
    )

    const incompleteRoot = await tempRoot()
    await bindReleaseIdentity(incompleteRoot)
    await acquireRunLock(incompleteRoot, 'run-1')
    const incomplete = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [
        {
          directory: 'openspec/changes/archive/2026-11-24-alpha',
          proposal: '# Proposal\n\n### New Capabilities\n\n- `core`: new capability\n',
          specs: {},
        },
        AUTH_RELEASE_ARCHIVE,
      ],
    })
    const missingDelta = await openReleasePullRequest({
      root: incompleteRoot,
      config: configAt(incompleteRoot),
      version: '1.2.4',
      body: 'Release batch',
      git: incomplete,
      gh: incomplete,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(missingDelta.ok).toBe(false)
    expect(missingDelta.reason).toMatch(/without a delta spec/u)
    expect(
      incomplete.calls.some(
        (call) =>
          call.command === process.execPath &&
          (call.args[0] ?? '').replaceAll('\\', '/').endsWith('scripts/release-prepare.ts'),
      ),
    ).toBe(false)
  })

  it('stops the release when a merged implementation pull request has no archived artifacts', async () => {
    const root = await tempRoot()
    await bindReleaseIdentity(root)
    await acquireRunLock(root, 'run-1')
    const missing = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [],
    })
    const plan = await planRelease({ root, git: missing, gh: missing, token: 'token', now: NOW })
    expect(plan.action).toBe('stop')
    expect(plan.reason).toMatch(/no archived change/u)
    const refused = await openReleasePullRequest({
      root,
      config: configAt(root),
      version: '1.2.4',
      body: 'Release batch',
      git: missing,
      gh: missing,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(refused.ok).toBe(false)
    expect(refused.reason).toMatch(/stop/u)
    expect(
      missing.calls.some(
        (call) =>
          (call.command === process.execPath &&
            (call.args[0] ?? '').replaceAll('\\', '/').endsWith('scripts/release-prepare.ts')) ||
          (call.command === 'git' && (call.args[0] === 'push' || call.args[0] === 'commit')),
      ),
    ).toBe(false)

    const noDeltaRoot = await tempRoot()
    await bindReleaseIdentity(noDeltaRoot)
    await acquireRunLock(noDeltaRoot, 'run-1')
    const noDelta = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [{ ...AUTH_RELEASE_ARCHIVE, specs: {} }],
    })
    const blocked = await planRelease({
      root: noDeltaRoot,
      git: noDelta,
      gh: noDelta,
      token: 'token',
      now: NOW,
    })
    expect(blocked.action).toBe('stop')
    expect(blocked.reason).toMatch(/no readable delta spec/u)
  })

  it('merges the target into an existing release branch for a second fix with an unchanged version', async () => {
    const root = await tempRoot()
    await bindReleaseIdentity(root)
    await acquireRunLock(root, 'run-1')
    const existingPr = {
      number: 52,
      headRefName: 'automation/release/1.2.4',
      state: 'OPEN',
      baseRefName: 'main',
      title: 'Release v1.2.4',
      body: 'Release batch\n',
      author: { login: 'app/dsh-agent', id: 4242 },
      headRepositoryOwner: { login: 'owner' },
      headRefOid: 'f0'.repeat(20),
    }
    const stub = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [AUTH_RELEASE_ARCHIVE],
      open: [existingPr],
      staleReleaseBranch: true,
      prepareWrites: false,
    })
    const opened = await openReleasePullRequest({
      root,
      config: configAt(root),
      version: '1.2.4',
      body: 'Release batch',
      git: stub,
      gh: stub,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(opened).toMatchObject({ ok: true, number: 52 })
    const merge = stub.calls.find(
      (call) =>
        call.command === 'git' && call.args[0] === 'merge' && call.args.includes('--no-edit'),
    )
    expect(merge?.args).toContain(SHA)
    expect(stub.calls.some((call) => call.command === 'git' && call.args[0] === 'push')).toBe(true)
    const edit = stub.calls.find(
      (call) => call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'edit',
    )
    const body = edit?.args[edit.args.indexOf('--body') + 1] ?? ''
    expect(body).toContain('Confirmed merged implementations')
    expect(body).toContain('#17')
    const confirmed = ((await readJournal(root))?.entries ?? []).find(
      (entry) =>
        entry.kind === 'publication' &&
        entry.phase === 'confirmed' &&
        entry.data?.['destination'] === 'branch/release-update/1.2.4',
    )
    expect(confirmed?.data?.['revision']).toBe('e8'.repeat(20))
    expect(confirmed?.data?.['merged']).toEqual([17])
    expect(confirmed?.data?.['head']).toBe(SHA)
  })

  it('updates an open release pull request whose branch carries the previous version label', async () => {
    const root = await tempRoot()
    await bindReleaseIdentity(root)
    await acquireRunLock(root, 'run-1')
    const branch = 'automation/release/1.2.3'
    const existingPr = {
      number: 52,
      headRefName: branch,
      state: 'OPEN',
      baseRefName: 'main',
      title: 'Release v1.2.3',
      body: 'Release batch\n',
      author: { login: 'app/dsh-agent', id: 4242 },
      headRepositoryOwner: { login: 'owner' },
      headRefOid: 'f0'.repeat(20),
    }
    const stub = releaseSharedStub({
      commits: [RELEASE_DIRECT],
      merged: [CONFIRMED_RELEASE_MERGE],
      archived: [AUTH_RELEASE_ARCHIVE],
      open: [existingPr],
      releaseBranch: branch,
      staleReleaseBranch: true,
      prepareWrites: false,
    })
    const opened = await openReleasePullRequest({
      root,
      config: configAt(root),
      version: '1.2.4',
      body: 'Release batch',
      git: stub,
      gh: stub,
      token: 'token',
      runId: 'run-1',
      now: NOW,
      clock: CLOCK,
    })
    expect(opened).toMatchObject({ ok: true, number: 52 })
    expect(
      stub.calls.some(
        (call) =>
          call.command === 'git' &&
          call.args[0] === 'push' &&
          call.args.includes(`HEAD:refs/heads/${branch}`),
      ),
    ).toBe(true)
    expect(
      stub.calls.some(
        (call) => call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'edit',
      ),
    ).toBe(true)
  })

  it('refuses to open the release pull request after another run took the checkout lock', async () => {
    const root = await tempRoot()
    await writeFile(join(root, 'package.json'), '{"version":"1.2.4"}\n', 'utf8')
    await acquireRunLock(root, 'run-2')
    const stub = releaseSharedStub({ commits: [RELEASE_DIRECT] })
    const tool = implementationTool(root, { git: stub, gh: stub, openspec: stub })
    const opened = (await tool.execute(
      { action: 'open-release', version: '1.2.4', body: 'The releases.', runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(opened.ok).toBe(false)
    expect(opened.reason).toContain('the checkout lock is foreign')
    expect(
      stub.calls.some(
        (call) => call.args[0] === 'push' || (call.args[0] === 'pr' && call.args[1] === 'create'),
      ),
    ).toBe(false)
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
    attempt: 'claim-attempt',
    acquiredAt: NOW,
    expiresAt: NOW + 1,
    refSha: SHA,
  })
  await clearChangeClaim(root, 'auth')
  await expect(
    readFile(join(root, '.dsh', 'backlog', 'claims', 'auth.json'), 'utf8'),
  ).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

describe('release version planning', () => {
  it('accepts a prerelease root version and defines the next release', () => {
    expect(nextVersion('7.0.0-rc.1', 'patch')).toBe('7.0.0')
    expect(nextVersion('7.0.0-rc.1', 'minor')).toBe('7.1.0')
    expect(nextVersion('7.0.0', 'patch')).toBe('7.0.1')
    expect(nextVersion('7.0.0', 'minor')).toBe('7.1.0')
  })
})

describe('release version planning metadata', () => {
  it('treats build metadata as stable and keeps the patch increment', () => {
    expect(nextVersion('1.2.3+build.4', 'patch')).toBe('1.2.4')
    expect(nextVersion('7.0.0-rc1', 'patch')).toBe('7.0.0')
  })
})

describe('archived change names', () => {
  it('strips exactly the date prefix and compares the full name', () => {
    expect(archivedChangeName('2026-07-01-auth')).toBe('auth')
    expect(archivedChangeName('2026-07-03-add-auth')).toBe('add-auth')
    expect(archivedChangeName('auth')).toBe('auth')
  })
})

// ---------------------------------------------------------------------------
// 8.8 Checkout binding and lock re-verification before every safe point
// ---------------------------------------------------------------------------

describe('checkout binding and safe points', () => {
  it('refuses every mutating action outside the bootstrap-recorded automation checkout', async () => {
    const root = await tempRoot()
    await rm(join(root, '.dsh', 'backlog', 'tasks.json'), { force: true })
    const git = new Stub(() => ok())
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    const actions: ReadonlyArray<Record<string, unknown>> = [
      { action: 'select', runId: 'run-1' },
      { action: 'plan', runId: 'run-1' },
      { action: 'dispatch', change: 'auth', sha: SHA, lanes: [], runId: 'run-1' },
      { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
      { action: 'open-release', version: '1.2.4', body: 'The releases.', runId: 'run-1' },
      { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
      { action: 'archive-commit', change: 'auth', pullRequest: 5, runId: 'run-1', h1: H1 },
      { action: 'unarchive', change: 'auth', pullRequest: 5, runId: 'run-1' },
    ]
    for (const args of actions) {
      await expect(tool.execute(args, EXEC)).rejects.toThrow('is not that checkout')
    }
    // The binding is asserted before any command and before any state write, so
    // no HEAD moved, no worktree or journal fact exists, and nothing published.
    expect(git.calls).toEqual([])
    expect(await readJournal(root)).toBeUndefined()

    // A binding recorded for another checkout is just as foreign.
    await bindCheckout(root, join(dirname(root), 'demo-automation'))
    for (const args of actions) {
      await expect(tool.execute(args, EXEC)).rejects.toThrow('is not that checkout')
    }
    expect(git.calls).toEqual([])
  })

  it('refuses every safe point after another run took the checkout lock', async () => {
    const root = await implementationWorkspace()
    await holdRunLock(root, 'run-2', manualClock())
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          `worktree ${changeWorkspacePath(root)}\nbranch refs/heads/automation/impl/auth\n\n`,
        )
      }
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') {
        return ok(`${SHA}\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      return ok()
    })
    const tool = implementationTool(
      root,
      { git, gh: git, openspec: git },
      taskReviewApi({ checked: 1, passed: 1, missing: [] }),
    )
    const calls: ReadonlyArray<Record<string, unknown>> = [
      { action: 'select', runId: 'run-1' },
      { action: 'dispatch', change: 'auth', sha: SHA, lanes: ['the change'], runId: 'run-1' },
      { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
      { action: 'open-release', version: '6.1.0', body: 'The releases.', runId: 'run-1' },
      { action: 'archive-prepare', change: 'auth', pullRequest: 5, runId: 'run-1' },
      { action: 'archive-commit', change: 'auth', pullRequest: 5, runId: 'run-1', h1: H1 },
      { action: 'unarchive', change: 'auth', pullRequest: 5, runId: 'run-1' },
    ]
    for (const args of calls) {
      if (args['action'] === 'open-release') {
        // The release path reports its refusal instead of throwing.
        expect(await tool.execute(args, EXEC)).toMatchObject({ ok: false })
        const refused = (await tool.execute(args, EXEC)) as { reason?: string }
        expect(refused.reason).toContain('foreign')
        continue
      }
      await expect(tool.execute(args, EXEC)).rejects.toThrow('foreign')
    }
    // Every refusal happens before a ref, the index, HEAD, or the tracker is written.
    expect(writtenCalls(git)).toEqual([])
  })

  it('refuses a switch when the lock expires during the target read', async () => {
    const root = await tempRoot()
    const clock = manualClock()
    await holdRunLock(root, 'run-1', clock, 5_000)
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') {
        return ok(`${SHA}\n`)
      }
      if (command === 'git' && args[0] === 'ls-tree') {
        // The tree read outlives the lock: the switch must re-read the clock.
        clock.advance(60_000)
        return ok('')
      }
      return ok()
    })
    const tool = implementationTool(
      root,
      { git, gh: git, openspec: git },
      undefined,
      undefined,
      clock.read,
    )
    await expect(tool.execute({ action: 'select', runId: 'run-1' }, EXEC)).rejects.toThrow(
      'expired',
    )
    expect(git.calls.some((call) => call.args[0] === 'switch')).toBe(false)
  })

  it('refuses a push when the lock expires or HEAD moves during the publication', async () => {
    const expiring = await implementationWorkspace()
    const clock = manualClock()
    await holdRunLock(expiring, 'run-1', clock, 5_000)
    const slow = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          `worktree ${changeWorkspacePath(expiring)}\nbranch refs/heads/automation/impl/auth\n\n`,
        )
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${H2}\n`)
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'show') return ok('{"version":"6.1.0"}')
      if (command === 'git' && args[0] === 'status') {
        // The status read outlives the lock: the pre-push check re-reads it.
        clock.advance(60_000)
        return ok()
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return ok()
    })
    const expiringTool = implementationTool(
      expiring,
      { git: slow, gh: slow, openspec: slow },
      taskReviewApi({ checked: 1, passed: 1, missing: [] }),
      undefined,
      clock.read,
    )
    await expect(
      expiringTool.execute(
        { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('expired')
    expect(writtenCalls(slow)).toEqual([])

    // The branch moved between the head this operation published and the push.
    const moved = await implementationWorkspace()
    let head = H2
    const drift = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          `worktree ${changeWorkspacePath(moved)}\nbranch refs/heads/automation/impl/auth\n\n`,
        )
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/impl/auth\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${head}\n`)
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'show') return ok('{"version":"6.1.0"}')
      if (command === 'git' && args[0] === 'status') {
        head = H3
        return ok()
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return ok()
    })
    const drifted = implementationTool(
      moved,
      { git: drift, gh: drift, openspec: drift },
      taskReviewApi({ checked: 1, passed: 1, missing: [] }),
    )
    await expect(
      drifted.execute(
        { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('revision')
    expect(writtenCalls(drift)).toEqual([])
  })

  it('refuses a dispatch whose checkout left the selected revision', async () => {
    const root = await implementationWorkspace()
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') {
        return ok(`${SHA}\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('HEAD\n')
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${H2}\n`)
      return ok()
    })
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    await expect(
      tool.execute(
        { action: 'dispatch', change: 'auth', sha: SHA, lanes: ['the change'], runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow('revision')
    expect(git.calls.some((call) => call.args[0] === 'branch' || call.args[0] === 'worktree')).toBe(
      false,
    )
  })
})

// ---------------------------------------------------------------------------
// 8.9 Publication intent before the external action, confirmation after
// ---------------------------------------------------------------------------

/** The pull-request command seam one publication retry drives. */
function publishableStub(
  options: {
    readonly head?: () => string
    readonly beforePush?: () => CommandResult | undefined
    readonly counter?: { pushes: number; creates: number }
    /** The open pull requests the list read returns, as JSON. */
    readonly list?: () => string
    /** The read-back of a created pull request; the default is one Read-back. */
    readonly view?: () => CommandResult
  } = {},
): Stub {
  const head = options.head ?? (() => H2)
  const counter = options.counter ?? { pushes: 0, creates: 0 }
  return new Stub((command, args) => {
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
      return ok(
        `worktree ${changeWorkspacePath(latestTempRoot)}\nbranch refs/heads/automation/impl/auth\n\n`,
      )
    }
    if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
      return ok('automation/impl/auth\n')
    }
    if (command === 'git' && args[0] === 'rev-parse') return ok(`${head()}\n`)
    if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
      return ok('https://github.com/owner/repo.git\n')
    }
    if (command === 'git' && args[0] === 'show') return ok('{"version":"6.1.0"}')
    if (command === 'git' && args[0] === 'status') return ok()
    if (command === 'git' && args[0] === 'push') {
      counter.pushes += 1
      return options.beforePush?.() ?? ok()
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return ok(options.list?.() ?? '[]')
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      counter.creates += 1
      return ok('https://github.com/owner/repo/pull/77\n')
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
      return (
        options.view?.() ??
        ok(
          JSON.stringify({
            number: 77,
            headRefName: 'automation/impl/auth',
            baseRefName: 'main',
            headRefOid: head(),
            body: 'Refs #7',
            state: 'OPEN',
            url: 'https://github.com/owner/repo/pull/77',
            labels: [{ name: 'automation' }, { name: 'openspec-change-applying' }],
            author: { login: 'dsh-agent[bot]' },
            headRepositoryOwner: { login: 'owner' },
            headRepository: { name: 'repo', owner: { login: 'owner' } },
            baseRepository: { name: 'repo', owner: { login: 'owner' } },
          }),
        )
      )
    }
    return ok()
  })
}

/** Open the implementation pull request through the real Host tool. */
function openThrough(root: string, stub: Stub): Promise<unknown> {
  return implementationTool(
    root,
    { git: stub, gh: stub, openspec: stub },
    taskReviewApi({ checked: 1, passed: 1, missing: [] }),
  ).execute({ action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' }, EXEC)
}

describe('publication intent', () => {
  it('resumes a failed push under the same tuple and never sends a confirmed one again', async () => {
    const root = await implementationWorkspace()
    const counter = { pushes: 0, creates: 0 }
    let refuse = true
    const gh = publishableStub({
      counter,
      beforePush: () => {
        if (!refuse) return undefined
        refuse = false
        return failed('the remote refused the push')
      },
    })
    await expect(openThrough(root, gh)).rejects.toThrow('could not be pushed')
    expect(counter).toEqual({ pushes: 1, creates: 0 })
    // The unconfirmed intent is what the retry resumes: the same destination at
    // the same revision pushes once and opens the one pull request.
    const opened = (await openThrough(root, gh)) as { number: number }
    expect(opened.number).toBe(77)
    expect(counter).toEqual({ pushes: 2, creates: 1 })
    // The retry resumes the review it already consumed for this assignment.
    const journal = (await readJournal(root))?.entries ?? []
    expect(
      journal.filter((entry) => entry.kind === 'review' && entry.phase === 'consumed'),
    ).toHaveLength(1)
    const facts = journal.filter((entry) => entry.kind === 'publication')
    expect(facts.filter((entry) => entry.phase === 'attempted')).toHaveLength(3)
    const confirmed = facts.filter((entry) => entry.phase === 'confirmed')
    expect(confirmed.map((entry) => entry.data?.['destination'])).toEqual([
      'branch/implementation/auth',
      'pr/implementation/auth',
    ])
    for (const fact of confirmed) {
      expect(fact.owner).toEqual({ job: 'implementation', runId: 'run-1' })
      expect(typeof fact.attempt === 'string' && fact.attempt !== '').toBe(true)
      expect(fact.data?.['revision']).toBe(H2)
    }
    // A confirmed tuple is never repeated: the recorded read-back is the answer.
    const again = (await openThrough(root, gh)) as { number: number; url: string }
    expect(again).toMatchObject({ number: 77, url: 'https://github.com/owner/repo/pull/77' })
    expect(counter).toEqual({ pushes: 2, creates: 1 })
  })

  it('reconciles a create whose read-back was lost instead of refusing the existing pull request', async () => {
    const root = await implementationWorkspace()
    const counter = { pushes: 0, creates: 0 }
    let lost = true
    const gh = publishableStub({
      counter,
      list: () =>
        lost
          ? '[]'
          : JSON.stringify([{ number: 77, headRefName: 'automation/impl/auth', body: 'Refs #7' }]),
      view: () =>
        lost
          ? failed('the read-back timed out')
          : ok(
              JSON.stringify({
                number: 77,
                headRefName: 'automation/impl/auth',
                baseRefName: 'main',
                headRefOid: H2,
                body: 'Refs #7',
                state: 'OPEN',
                url: 'https://github.com/owner/repo/pull/77',
                labels: [{ name: 'automation' }, { name: 'openspec-change-applying' }],
                author: { login: 'dsh-agent[bot]' },
                headRepositoryOwner: { login: 'owner' },
                headRepository: { name: 'repo', owner: { login: 'owner' } },
                baseRepository: { name: 'repo', owner: { login: 'owner' } },
              }),
            ),
    })
    await expect(openThrough(root, gh)).rejects.toThrow('could not be read back')
    expect(counter).toEqual({ pushes: 1, creates: 1 })
    // The create reached GitHub even though its confirmation was lost: the
    // retry reads that pull request back and confirms the journaled intent
    // instead of calling it a second pull request.
    lost = false
    const recovered = (await openThrough(root, gh)) as { number: number; url: string }
    expect(recovered).toMatchObject({
      number: 77,
      url: 'https://github.com/owner/repo/pull/77',
    })
    expect(counter).toEqual({ pushes: 1, creates: 1 })
    const confirmed = ((await readJournal(root))?.entries ?? []).filter(
      (entry) =>
        entry.kind === 'publication' &&
        entry.phase === 'confirmed' &&
        entry.data?.['destination'] === 'pr/implementation/auth',
    )
    expect(confirmed).toHaveLength(1)
    expect(confirmed[0]?.data?.['number']).toBe(77)
  })

  it('reconciles an expired run publication so the claim takeover is not refused', async () => {
    const root = await tempRoot()
    await writeFile(
      join(root, '.dsh', 'backlog.json'),
      JSON.stringify({
        tracker: 'github',
        repository: 'owner/name',
        app: { appId: '1', installationId: '2', privateKeySecret: 'backlog/app-key' },
      }),
      'utf8',
    )
    const clock = manualClock()
    // Run r1 left a publication attempt whose create confirmation never landed.
    await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-1',
      ttlMs: 1_000,
      now: clock.read,
    })
    const attempt = 'r1-attempt'
    await appendJournalEntry(root, {
      kind: 'publication',
      key: 'implementation-pr/auth',
      phase: 'attempted',
      runId: 'run-1',
      owner: { job: 'implementation', runId: 'run-1' },
      attempt,
      change: 'auth',
      data: {
        destination: 'pr/implementation/auth',
        revision: H2,
        branch: 'automation/impl/auth',
        issues: [7],
      },
    })
    clock.advance(60_000)
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    await holdRunLock(root, 'run-2', clock)
    // The next implementation action observes the interrupted run's pull request.
    const observed = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            number: 77,
            headRefName: 'automation/impl/auth',
            baseRefName: 'main',
            headRefOid: H2,
            body: 'Refs #7',
            state: 'OPEN',
            url: 'https://github.com/owner/repo/pull/77',
            labels: [{ name: 'automation' }, { name: 'openspec-change-applying' }],
            author: { login: 'dsh-agent[bot]' },
            headRepositoryOwner: { login: 'owner' },
            headRepository: { name: 'repo', owner: { login: 'owner' } },
            baseRepository: { name: 'repo', owner: { login: 'owner' } },
          }),
        )
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
        return ok(JSON.stringify([{ number: 77, state: 'OPEN' }]))
      }
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') {
        return ok(`${SHA}\n`)
      }
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      return ok()
    })
    const tool = implementationTool(
      root,
      { git: observed, gh: observed, openspec: observed },
      undefined,
      undefined,
      clock.read,
    )
    await tool.execute({ action: 'select', runId: 'run-2' }, EXEC)
    const journal = (await readJournal(root))?.entries ?? []
    const confirmed = journal.find(
      (entry) =>
        entry.kind === 'publication' &&
        entry.phase === 'confirmed' &&
        entry.key === 'implementation-pr/auth',
    )
    expect(confirmed?.attempt).toBe(attempt)
    expect(confirmed?.data?.['number']).toBe(77)
    // The confirmed read is what lets the expired lease be consumed.
    expect(journal.some((entry) => entry.kind === 'lease' && entry.phase === 'consumed')).toBe(true)

    // With the outcome journaled, the claim tool can take the expired lease.
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const api: GithubApi = {
      request<T>(request: {
        readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
        readonly path: string
      }): Promise<{ readonly status: number; readonly data: T }> {
        if (request.path.endsWith('/access_tokens')) {
          return Promise.resolve({
            status: 201,
            data: { token: 'ghs_app', expires_at: '2026-12-13T00:00:00Z' } as T,
          })
        }
        if (request.path === '/app') {
          return Promise.resolve({ status: 200, data: { slug: 'dsh-agent' } as T })
        }
        if (request.path.startsWith('/users/')) {
          return Promise.resolve({
            status: 200,
            data: { id: 777, login: 'dsh-agent[bot]', type: 'Bot' } as T,
          })
        }
        if (request.method === 'POST' && request.path === '/repos/owner/name/git/refs') {
          return Promise.resolve({
            status: 201,
            data: { ref: 'refs/heads/automation/claim/auth', object: { sha: SHA } } as T,
          })
        }
        if (request.method === 'GET' && request.path.startsWith('/repos/owner/name/git/ref/')) {
          return Promise.resolve({ status: 404, data: {} as T })
        }
        return Promise.resolve({ status: 500, data: {} as T })
      },
    }
    const unused: CommandRunner = { run: () => Promise.resolve(failed()) }
    const seams: HostSeams = {
      resolveRoot: () => root,
      gh: unused,
      openspec: unused,
      git: unused,
      api,
      credentials: {
        readRecord: () => Promise.resolve({ kind: 'grant' as const, payload: { privateKey: pem } }),
      },
      schedule: () => undefined,
      tools: undefined,
      readConfig: (path) => readBacklogConfig(path),
      now: clock.read,
    }
    const claimed = (await buildClaimTool(seams).execute(
      { action: 'create', change: 'auth', sha: SHA, runId: 'run-2' },
      EXEC,
    )) as { created?: boolean; reason?: string }
    expect(claimed.reason).toBeUndefined()
    expect(claimed.created).toBe(true)
    expect((await readClaimRecord(root, 'auth'))?.runId).toBe('run-2')
  })

  it('refuses a different revision or destination for a slot this run recorded', async () => {
    const root = await implementationWorkspace()
    let head = H2
    const counter = { pushes: 0, creates: 0 }
    const gh = publishableStub({ counter, head: () => head })
    expect(await openThrough(root, gh)).toMatchObject({ number: 77 })
    expect(counter).toEqual({ pushes: 1, creates: 1 })

    // The same slot at a moved revision is a different publication: refused.
    head = H3
    await expect(openThrough(root, gh)).rejects.toThrow('different destination or revision')
    expect(counter).toEqual({ pushes: 1, creates: 1 })

    // The same slot recorded for another destination refuses as well, and the
    // remedy names the recorded tuple.
    head = H2
    const recorded = ((await readJournal(root))?.entries ?? []).find(
      (entry) =>
        entry.kind === 'publication' &&
        entry.phase === 'confirmed' &&
        entry.data?.['destination'] === 'pr/implementation/auth',
    )
    expect(recorded).toBeDefined()
    await appendJournalEntry(root, {
      kind: 'publication',
      key: recorded?.key ?? '',
      phase: 'attempted',
      runId: 'run-1',
      owner: { job: 'implementation', runId: 'run-1' },
      attempt: 'other-destination',
      data: { destination: 'pr/implementation/other', revision: H2 },
    })
    await expect(openThrough(root, gh)).rejects.toThrow('pr/implementation/other')
    expect(counter).toEqual({ pushes: 1, creates: 1 })
  })

  it('publishes the release branch and pull request once and journals both tuples', async () => {
    const root = await tempRoot()
    await bindReleaseIdentity(root)
    await acquireRunLock(root, 'run-1')
    await writeFile(join(root, 'package.json'), '{"version":"1.2.4"}\n', 'utf8')
    const base = 'b0'.repeat(20)
    const head = SHA
    const committedHead = 'c3'.repeat(20)
    let currentHead = head
    let pushes = 0
    let creates = 0
    let prepared = false
    let dirty = false
    let preparedVersion: string | undefined
    let viewTitle = 'Release v1.2.4'
    let viewBody = 'The releases.\n'
    let viewBranch = 'automation/release/1.2.4'
    let viewNumber = 88
    const stub = new Stub((command, args) => {
      if (command === process.execPath) {
        if ((args[0] ?? '').replaceAll('\\', '/').endsWith('scripts/release-window.ts')) {
          return ok(JSON.stringify({ from: 'v1.2.3', to: head, changes: [], issues: [] }))
        }
        if ((args[0] ?? '').replaceAll('\\', '/').endsWith('scripts/release-prepare.ts')) {
          if (!prepared) {
            prepared = true
            dirty = true
          }
          const versionIndex = args.indexOf('--version')
          preparedVersion = versionIndex >= 0 ? args[versionIndex + 1] : preparedVersion
          return ok()
        }
        return ok()
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') {
        creates += 1
        viewTitle = args[args.indexOf('--title') + 1] ?? viewTitle
        viewBody = args[args.indexOf('--body') + 1] ?? viewBody
        viewBranch = args[args.indexOf('--head') + 1] ?? viewBranch
        viewNumber = 88
        return ok('https://github.com/owner/repo/pull/88\n')
      }
      if (command === 'gh' && args[0] === 'api') {
        const endpoint = args.at(-1) ?? ''
        if (endpoint.includes('/releases')) {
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
        if (endpoint.includes('/pulls?')) {
          if (!endpoint.includes('state=closed')) return ok('[[]]')
          return ok(
            JSON.stringify([
              [
                {
                  number: CONFIRMED_RELEASE_MERGE.number,
                  title: CONFIRMED_RELEASE_MERGE.title,
                  body: CONFIRMED_RELEASE_MERGE.body,
                  merged_at: '2026-12-01T00:00:00Z',
                  merge_commit_sha: CONFIRMED_RELEASE_MERGE.mergeCommit.oid,
                  head: {
                    ref: CONFIRMED_RELEASE_MERGE.headRefName,
                    repo: { owner: { login: 'owner' } },
                  },
                  base: { ref: 'main' },
                  user: { login: 'app/dsh-agent', id: 4242 },
                },
              ],
            ]),
          )
        }
        if (/\/issues\/\d+$/u.test(endpoint)) {
          return ok(JSON.stringify({ number: 7, labels: [] }))
        }
        return ok('[]')
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
        return ok(JSON.stringify(args.includes('merged') ? [CONFIRMED_RELEASE_MERGE] : []))
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            number: viewNumber,
            title: viewTitle,
            body: viewBody,
            state: 'OPEN',
            headRefName: viewBranch,
            baseRefName: 'main',
            author: { login: 'app/dsh-agent', id: 4242 },
            headRepositoryOwner: { login: 'owner' },
            headRefOid: currentHead,
            url: `https://github.com/owner/repo/pull/${String(viewNumber)}`,
          }),
        )
      }
      if (command === 'gh' && args[0] === 'repo' && args[1] === 'view') {
        return ok(JSON.stringify({ nameWithOwner: 'owner/repo' }))
      }
      if (command === 'gh' && args[0] === 'release' && args[1] === 'list') {
        return ok(
          JSON.stringify([
            {
              tagName: 'v1.2.3',
              isDraft: false,
              isPrerelease: false,
              publishedAt: '2026-12-01T00:00:00Z',
            },
          ]),
        )
      }
      if (command === 'gh' && args[0] === 'issue' && args[1] === 'list') return ok('[]')
      if (command === 'gh') return ok('[]')
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok('automation/release/1.2.4\n')
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') {
        return ok(`${head}\n`)
      }
      if (
        command === 'git' &&
        args[0] === 'rev-parse' &&
        (args[1] ?? '').startsWith('refs/tags/')
      ) {
        return ok(`${base}\n`)
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${currentHead}\n`)
      if (command === 'git' && args[0] === 'merge-base') return ok()
      if (command === 'git' && args[0] === 'tag') return ok('v1.2.3\n')
      if (command === 'git' && args[0] === 'status') {
        return ok(dirty ? ' M package.json\n M packages/setup/package.json\n' : '')
      }
      if (command === 'git' && args[0] === 'add') return ok()
      if (command === 'git' && args[0] === 'commit') {
        dirty = false
        currentHead = committedHead
        return ok()
      }
      if (command === 'git' && args[0] === 'push') {
        pushes += 1
        return ok()
      }
      if (command === 'git' && args[0] === 'ls-remote') {
        return ok(`${currentHead}\trefs/heads/${viewBranch}\n`)
      }
      if (command === 'git' && args[0] === 'ls-tree') {
        const path = args.at(-1) ?? ''
        if (path.endsWith('/specs')) {
          return ok('openspec/changes/archive/2026-12-01-auth/specs/auth/spec.md\n')
        }
        if (path === 'openspec/changes/archive') {
          return ok('openspec/changes/archive/2026-12-01-auth/proposal.md\n')
        }
        return ok('')
      }
      if (command === 'git' && args[0] === 'show') {
        if (args[1]?.endsWith('package.json')) {
          return ok(
            JSON.stringify({
              version: args[1]?.startsWith(`${committedHead}:`)
                ? (preparedVersion ?? '1.2.4')
                : '1.2.3',
            }),
          )
        }
        if (args[1]?.endsWith('/proposal.md')) return ok('# Proposal\n\nFixes #7\n')
        if (args[1]?.endsWith('/design.md')) return ok('# Design\n')
        if (args[1]?.endsWith('/tasks.md')) return ok('- [x] 1.1 Done\n')
        if (args[1]?.endsWith('/specs/auth/spec.md')) {
          return ok('## ADDED Requirements\n\n')
        }
        return failed('missing')
      }
      if (command === 'git' && args[0] === 'log') {
        if (args.includes('--diff-filter=A')) {
          return ok('\nopenspec/changes/archive/2026-12-01-auth/proposal.md\n')
        }
        const withBody = (args[1] ?? '').includes('%b')
        return ok(`${RELEASE_DIRECT.sha}\u001f${withBody ? '' : 'chore: release batch'}\u001e\n`)
      }
      if (command === 'git' && args[0] === 'diff') return ok('')
      if (command === 'git' && args[0] === 'grep') return failed()
      return ok()
    })
    const tool = implementationTool(root, { git: stub, gh: stub, openspec: stub })
    const release = (): Promise<unknown> =>
      tool.execute(
        { action: 'open-release', version: '1.2.4', body: 'The releases.', runId: 'run-1' },
        EXEC,
      )
    expect(await release()).toMatchObject({ ok: true, number: 88 })
    expect({ pushes, creates }).toEqual({ pushes: 1, creates: 1 })
    const confirmed = ((await readJournal(root))?.entries ?? []).filter(
      (entry) => entry.kind === 'publication' && entry.phase === 'confirmed',
    )
    expect(confirmed.map((entry) => entry.data?.['destination'])).toEqual([
      'branch/release/1.2.4',
      'pr/release/1.2.4',
    ])
    expect(confirmed.every((entry) => entry.data?.['revision'] === committedHead)).toBe(true)
    // The confirmed release pull request is not created again.
    expect(await release()).toMatchObject({ ok: true, number: 88 })
    expect({ pushes, creates }).toEqual({ pushes: 1, creates: 1 })
  })
})

describe('change worktree and lane handoff', () => {
  it('resolves the dedicated implementation worktree per change', async () => {
    const root = await tempRoot()
    const changePath = join(dirname(root), `${basename(root)}-change-auth`)
    const git = new Stub((_command, args) =>
      args[0] === 'worktree' && args[1] === 'list'
        ? ok(
            `worktree ${root}\nbranch refs/heads/main\n\nworktree ${changePath}\nbranch refs/heads/automation/impl/auth\n\n`,
          )
        : ok(),
    )
    await expect(resolveChangeWorkspace({ root, change: 'auth', git })).resolves.toBe(changePath)
    const shared = new Stub((_command, args) =>
      args[0] === 'worktree' && args[1] === 'list'
        ? ok(`worktree ${root}\nbranch refs/heads/automation/impl/auth\n\n`)
        : ok(),
    )
    await expect(resolveChangeWorkspace({ root, change: 'auth', git: shared })).rejects.toThrow(
      /shared automation checkout/u,
    )
    await expect(resolveChangeWorkspace({ root, change: 'other', git })).rejects.toThrow(
      /no dedicated implementation worktree/u,
    )
    const failedListing = new Stub(() => failed('not a git repository'))
    await expect(
      resolveChangeWorkspace({ root, change: 'auth', git: failedListing }),
    ).rejects.toThrow(/worktree mapping/u)
  })

  it('writes dispatched lane identities into the shared workflows handoff', async () => {
    const root = await dispatchedWorkspace('- [ ] 1.1 Task\n')
    const changePath = join(dirname(root), `${basename(root)}-change-auth`)
    const handoff = JSON.parse(
      await readFile(laneHandoffFile(changePath, 'auth'), 'utf8'),
    ) as unknown
    expect(handoff).toMatchObject({
      version: 1,
      change: 'auth',
      lanes: [{ lane: 'auth#1' }],
    })
    await expect(readFile(laneHandoffFile(root, 'auth'), 'utf8')).rejects.toThrow()
  })

  it('writes the lane handoff into the dedicated change worktree', async () => {
    const root = await tempRoot()
    const changePath = join(dirname(root), `${basename(root)}-change-auth`)
    await mkdir(changePath, { recursive: true })
    await writePlan(root, 'auth', {
      created: '2026-01-01',
      files: {
        'proposal.md': 'Fixes #7\n',
        'design.md': '# Design\n',
        'tasks.md': '## Runtime\n\n- [ ] 1.1 Task\n',
        '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
        'specs/core/spec.md': '# Spec\n',
        'reviews/1.json': '{"verdict":"PASS"}\n',
      },
    })
    await writeFile(join(root, 'package.json'), '{"version":"6.1.0"}\n', 'utf8')
    await acquireRunLock(root, 'run-1')
    await claimChange(root, 'auth', SHA)
    const git = new Stub((command, args) => {
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          `worktree ${root}\nbranch refs/heads/main\n\nworktree ${changePath}\nbranch refs/heads/automation/impl/auth\n\n`,
        )
      }
      return ok()
    })
    await selectForDispatch(root, 'auth', SHA)
    await dispatchLanes({
      root,
      change: 'auth',
      git,
      sha: SHA,
      lanes: ['Runtime'],
      runId: 'run-1',
      receipts: receiptApi(),
      now: NOW,
      clock: CLOCK,
    })
    const handoff = JSON.parse(
      await readFile(laneHandoffFile(changePath, 'auth'), 'utf8'),
    ) as unknown
    expect(handoff).toMatchObject({
      version: 1,
      change: 'auth',
      lanes: [{ lane: 'auth#1' }],
    })
    await expect(readFile(laneHandoffFile(root, 'auth'), 'utf8')).rejects.toThrow()
  })
})

describe('dedicated implementation worktree publication', () => {
  async function separateWorkspace() {
    const root = await implementationWorkspace()
    const workspace = join(dirname(root), `${basename(root)}-change-auth`)
    cleanups.push(async () => {
      await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    await mkdir(join(workspace, 'openspec', 'changes', 'auth', 'reviews'), { recursive: true })
    for (const relative of [
      'proposal.md',
      'design.md',
      'tasks.md',
      '.openspec.yaml',
      'reviews/1.json',
    ]) {
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', relative),
        await readFile(join(root, 'openspec', 'changes', 'auth', relative), 'utf8'),
        'utf8',
      )
    }
    await writeFile(
      join(workspace, 'package.json'),
      await readFile(join(root, 'package.json'), 'utf8'),
      'utf8',
    )
    const assignment = JSON.parse(
      await readFile(join(root, '.dsh', 'backlog', 'implementation', 'auth.json'), 'utf8'),
    ) as { lanes: Array<{ worktree: string }> }
    const lanePath = assignment.lanes[0]?.worktree ?? ''
    const runner = new CwdStub((command, args, cwd) => {
      if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
        return ok(
          `worktree ${root}\nbranch refs/heads/main\n\nworktree ${workspace}\nbranch refs/heads/automation/impl/auth\n\n`,
        )
      }
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok(
          cwd === workspace
            ? 'automation/impl/auth\n'
            : cwd === root
              ? 'main\n'
              : `automation/impl/auth-lane-1\n`,
        )
      }
      if (command === 'git' && args[0] === 'rev-parse') return ok(`${H2}\n`)
      if (command === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      if (command === 'git' && args[0] === 'show') return ok('{"version":"6.1.0"}\n')
      if (command === 'git' && args[0] === 'status') return ok()
      if (command === 'git' && args[0] === 'merge-base') return ok()
      if (command === 'git' && args[0] === 'push') return ok()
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
            headRefOid: H2,
            body: 'Refs #7',
            state: 'OPEN',
            url: 'https://github.com/owner/repo/pull/77',
            labels: [{ name: 'automation' }, { name: 'openspec-change-applying' }],
            author: { login: 'dsh-agent[bot]' },
            headRepositoryOwner: { login: 'owner' },
            headRepository: { name: 'repo', owner: { login: 'owner' } },
            baseRepository: { name: 'repo', owner: { login: 'owner' } },
          }),
        )
      }
      return ok()
    })
    const reviews: ReviewStatusApi = {
      summaries: (target) =>
        Promise.resolve(
          target === workspace
            ? {
                auth: {
                  spec: null,
                  tasks: {
                    checked: 1,
                    passed: 1,
                    missing: [],
                    at: '2026-12-12T00:00:00.000Z',
                  },
                },
              }
            : {},
        ),
      assignmentStatus: (target, request) =>
        Promise.resolve(
          target === lanePath
            ? {
                status: 'current-pass' as const,
                current: true,
                kind: request.kind,
                change: request.change,
                worktree: target,
                checkedTaskIds: request.assignedTaskIds ?? [],
                ...(request.runId === undefined ? {} : { runId: request.runId }),
                reason: 'the lane worktree holds the local review record',
              }
            : {
                status: 'pending' as const,
                current: false,
                kind: request.kind,
                change: request.change,
                worktree: target,
                reason: 'the assembled workspace holds no local review run record',
              },
        ),
    }
    return { root, workspace, lanePath, runner, reviews }
  }

  it('publishes from the dedicated worktree while keeping lock and records in the automation root', async () => {
    const { root, workspace, runner, reviews } = await separateWorkspace()
    const tool = implementationTool(root, { git: runner, gh: runner, openspec: runner }, reviews)
    const opened = (await tool.execute(
      { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
      EXEC,
    )) as { number: number; head: string }
    expect(opened).toMatchObject({ number: 77, head: H2 })
    const push = runner.calls.find((call) => call.command === 'git' && call.args[0] === 'push')
    expect(push?.cwd).toBe(workspace)
    expect(
      runner.calls.some(
        (call) =>
          call.command === 'git' &&
          call.args[0] === 'rev-parse' &&
          call.args[1] === '--abbrev-ref' &&
          call.cwd === root,
      ),
    ).toBe(false)
    const handoff = JSON.parse(await readFile(laneHandoffFile(workspace, 'auth'), 'utf8')) as {
      lanes: Array<{ lane: string; head?: string }>
    }
    expect(handoff.lanes[0]).toMatchObject({ lane: 'auth#1', head: H2 })
    await expect(readFile(laneHandoffFile(root, 'auth'), 'utf8')).rejects.toThrow()
    expect(await readCheckoutLock(root)).toBeDefined()
    expect(await readClaimRecord(root, 'auth')).toBeDefined()
  })

  it('confirms portable approvals and delivered commits without a local reviewer run record in the assembled worktree', async () => {
    const { root, workspace, runner, reviews } = await separateWorkspace()
    const tool = implementationTool(root, { git: runner, gh: runner, openspec: runner }, reviews)
    expect(
      await tool.execute(
        { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
        EXEC,
      ),
    ).toMatchObject({ number: 77 })
    const handoff = JSON.parse(await readFile(laneHandoffFile(workspace, 'auth'), 'utf8')) as {
      lanes: Array<{ lane: string; head?: string }>
    }
    expect(handoff.lanes[0]?.head).toBe(H2)

    const excluded = await separateWorkspace()
    const refusingRunner = new CwdStub((command, args, cwd) =>
      command === 'git' && args[0] === 'merge-base'
        ? failed('not an ancestor')
        : (() => {
            if (command === 'git' && args[0] === 'worktree' && args[1] === 'list') {
              return ok(
                `worktree ${excluded.root}\nbranch refs/heads/main\n\nworktree ${excluded.workspace}\nbranch refs/heads/automation/impl/auth\n\n`,
              )
            }
            if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
              return ok(cwd === excluded.root ? 'main\n' : 'automation/impl/auth\n')
            }
            if (command === 'git' && args[0] === 'rev-parse') return ok(`${H2}\n`)
            if (command === 'git' && args[0] === 'remote') {
              return ok('https://github.com/owner/repo.git\n')
            }
            if (command === 'git' && args[0] === 'show') return ok('{"version":"6.1.0"}\n')
            if (command === 'git' && args[0] === 'status') return ok()
            if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
            return ok()
          })(),
    )
    const refusingTool = implementationTool(
      excluded.root,
      { git: refusingRunner, gh: refusingRunner, openspec: refusingRunner },
      excluded.reviews,
    )
    await expect(
      refusingTool.execute(
        { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
        EXEC,
      ),
    ).rejects.toThrow(/not included in the assembled branch/u)
  })
})

describe('publication result delivery to issue sessions', () => {
  it('delivers the published implementation pull request into a bound persistent issue session', async () => {
    const root = await implementationWorkspace()
    await reserveIssueBinding({
      root,
      repository: 'owner/repo',
      issue: 7,
      checkout: root,
      now: () => NOW,
    })
    await updateIssueBinding(root, 7, (binding) => ({
      ...binding,
      taskId: 'task-7',
      sessionId: 'session-7',
      participation: 'nightly',
    }))
    const gh = pullRequestStub()
    const prompts: Array<{ sessionId: string; text: string }> = []
    const tool = buildImplementationTool({
      resolveRoot: () => root,
      gh,
      git: gh,
      openspec: gh,
      token: () => Promise.resolve('token'),
      reviews: () => taskReviewApi({ checked: 1, passed: 1, missing: [] }),
      receipts: () => receiptApi(),
      readConfig: () => configAt(root),
      now: () => NOW,
      sessions: () => ({
        prompt: (request) => {
          prompts.push({ sessionId: request.sessionId, text: request.content[0]?.text ?? '' })
          return Promise.resolve({ accepted: true })
        },
      }),
    })
    const opened = (await tool.execute(
      { action: 'open', change: 'auth', title: 'Implement auth', runId: 'run-1' },
      EXEC,
    )) as { number: number; deliveries?: Array<{ issue: number; status: string }> }
    expect(opened.number).toBe(77)
    expect(opened.deliveries).toMatchObject([{ issue: 7, status: 'confirmed' }])
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.sessionId).toBe('session-7')
    expect(prompts[0]?.text).toContain('pull request #77')
    expect(await readIssueBinding(root, 7)).toMatchObject({ change: 'auth' })
  })

  it('reports an unavailable session service and delivers the already published implementation pull request after recovery', async () => {
    const root = await implementationWorkspace()
    await reserveIssueBinding({
      root,
      repository: 'owner/repo',
      issue: 7,
      checkout: root,
      now: () => NOW,
    })
    await updateIssueBinding(root, 7, (binding) => ({
      ...binding,
      taskId: 'task-7',
      sessionId: 'session-7',
      participation: 'nightly',
    }))
    const gh = pullRequestStub()
    const prompts: Array<{ sessionId: string; text: string }> = []
    let session: IssueSessionApi | undefined
    const tool = buildImplementationTool({
      resolveRoot: () => root,
      gh,
      git: gh,
      openspec: gh,
      token: () => Promise.resolve('token'),
      reviews: () => taskReviewApi({ checked: 1, passed: 1, missing: [] }),
      receipts: () => receiptApi(),
      readConfig: () => configAt(root),
      now: () => NOW,
      sessions: () => session,
    })
    const args = {
      action: 'open',
      change: 'auth',
      title: 'Implement auth',
      runId: 'run-1',
    }
    const missing = (await tool.execute(args, EXEC)) as {
      number: number
      deliveryError?: string
    }
    expect(missing.number).toBe(77)
    expect(missing.deliveryError).toMatch(/session controller service is unavailable/u)
    const creates = (): number =>
      gh.calls.filter(
        (call) => call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'create',
      ).length
    expect(creates()).toBe(1)
    expect(prompts).toHaveLength(0)

    session = {
      prompt: (request) => {
        prompts.push({ sessionId: request.sessionId, text: request.content[0]?.text ?? '' })
        return Promise.resolve({ accepted: true })
      },
    }
    const recovered = (await tool.execute(args, EXEC)) as {
      number: number
      deliveryError?: string
      deliveries?: Array<{ issue: number; status: string }>
    }
    expect(recovered.number).toBe(77)
    expect(recovered.deliveryError).toBeUndefined()
    expect(recovered.deliveries).toMatchObject([{ issue: 7, status: 'confirmed' }])
    expect(creates()).toBe(1)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.sessionId).toBe('session-7')
    expect(prompts[0]?.text).toContain('pull request #77')
    expect(await readIssueBinding(root, 7)).toMatchObject({ change: 'auth' })
  })
})
