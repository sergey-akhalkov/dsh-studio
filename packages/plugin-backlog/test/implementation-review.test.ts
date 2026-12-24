import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { loadShippedDefinitions } from '../../plugin-workflows/src/host/definitions.ts'
import { currentSpecDigest } from '../../plugin-workflows/src/host/evidence.ts'
import { defaultGit } from '../../plugin-workflows/src/host/git.ts'
import { HostAuth } from '../../plugin-workflows/src/host/host-auth.ts'
import { sectionReviewDigest } from '../../plugin-workflows/src/host/review.ts'
import { reviewInputTree } from '../../plugin-workflows/src/host/review-snapshot.ts'
import { assignmentReviewStatus } from '../../plugin-workflows/src/host/review-status.ts'
import {
  createRun,
  pruneRuns,
  readAuthenticatedRun,
  writeRun,
} from '../../plugin-workflows/src/host/runs.ts'
import {
  resolveTaskSection,
  sectionRecordId,
  taskIdOf,
} from '../../plugin-workflows/src/host/tasks.ts'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { readBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import {
  type AssignmentReviewRequest,
  type AssignmentReviewStatus,
  type AutomationReceiptApi,
  advanceLanes,
  buildImplementationTool,
  dispatchLanes,
  laneReviews,
  type ReviewStatusApi,
  startDirectImplementation,
} from '../src/host/implementation.ts'
import {
  acquireCheckoutLock,
  acquireLease,
  appendJournalEntry,
  readCheckoutLock,
  readClaimRecord,
  readJournal,
  releaseCheckoutLock,
  writeClaimRecord,
  writeIdentity,
  writeIssueBinding,
  writeTaskBinding,
} from '../src/host/state.ts'
import { buildClaimTool, type HostSeams } from '../src/host/tools.ts'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const SHA = 'a1'.repeat(20)
const H2 = 'b2'.repeat(20)
const H3 = 'c3'.repeat(20)
const CLOCK = (): number => NOW
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'backlog-review-'))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  await writeTaskBinding(directory, { checkout: directory, jobs: {} })
  await mkdir(join(directory, '.dsh'), { recursive: true })
  await writeFile(
    join(directory, '.dsh', 'backlog.json'),
    JSON.stringify({
      tracker: 'github',
      repository: 'owner/name',
      app: { appId: '12345', installationId: '67890' },
    }),
    'utf8',
  )
  await writeIdentity(directory, {
    appLogin: 'dsh-agent[bot]',
    ownerLogin: 'owner',
    monitorLogin: 'dsh-agent[bot]',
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
    private readonly handle: (
      command: string,
      args: readonly string[],
      options?: { readonly env?: NodeJS.ProcessEnv; readonly cwd?: string },
    ) => CommandResult | Promise<CommandResult>,
  ) {}

  async run(
    command: string,
    args: readonly string[],
    options?: { readonly env?: NodeJS.ProcessEnv; readonly cwd?: string },
  ): Promise<CommandResult> {
    const result = await this.handle(command, args, options)
    this.calls.push({
      command,
      args: [...args],
      ...(options?.env === undefined ? {} : { env: options.env }),
    })
    return result
  }
}

function receiptApi(): AutomationReceiptApi {
  return {
    verify: () => Promise.resolve({ ok: true, digest: 'a'.repeat(64), kind: 'adoption' }),
    planDigest: () => Promise.resolve('a'.repeat(64)),
    issue: () => Promise.resolve({ ok: false, reason: 'not used' }),
  }
}

function passingReviews(
  options: {
    readonly status?: (
      workspace: string,
      request: AssignmentReviewRequest,
    ) => Promise<AssignmentReviewStatus>
    readonly coverage?: Readonly<Record<string, unknown>>
  } = {},
): ReviewStatusApi {
  return {
    summaries: (_workspace, changes) =>
      Promise.resolve(
        options.coverage ??
          Object.fromEntries(
            changes.map((change) => [
              change,
              {
                spec: { verdict: 'PASS', current: true, findings: 0 },
                tasks: {
                  checked: 1,
                  passed: 1,
                  missing: [],
                  at: '2026-12-12T00:00:00.000Z',
                },
              },
            ]),
          ),
      ),
    assignmentStatus: async (workspace, request) => {
      const status = await (options.status ?? defaultAssignmentStatus)(workspace, request)
      if (
        status.status === 'current-pass' &&
        request.runId !== undefined &&
        status.runId === undefined
      ) {
        return { ...status, runId: request.runId }
      }
      return status
    },
  }
}

function defaultAssignmentStatus(
  workspace: string,
  request: AssignmentReviewRequest,
): Promise<AssignmentReviewStatus> {
  return Promise.resolve({
    status: 'current-pass',
    current: true,
    kind: request.kind,
    change: request.change,
    worktree: workspace,
    checkedTaskIds: request.assignedTaskIds ?? [],
    reason: 'test PASS',
  })
}

function implementationTool(
  root: string,
  stubs: {
    readonly git: CommandRunner
    readonly gh: CommandRunner
    readonly openspec: CommandRunner
  },
  reviews: ReviewStatusApi = passingReviews(),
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
    readConfig: (path) => readBacklogConfig(path),
    now,
  })
}

const EXEC = { signal: new AbortController().signal } as unknown as ToolRunContext

async function acquireRunLock(
  root: string,
  runId: string,
  now: () => number = () => NOW,
): Promise<void> {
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
    now,
  })
  expect(lock.acquired).toBe(true)
}

async function writePlanFiles(
  root: string,
  change: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    const file = join(root, 'openspec', 'changes', change, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text, 'utf8')
  }
}

const completeFiles = (proposal = 'Fixes #7\n', tasks = '## 1. One\n\n- [ ] 1.1 Task\n') => ({
  'proposal.md': proposal,
  'design.md': '# Design\n',
  'tasks.md': tasks,
  '.openspec.yaml': 'schema: spec-driven\ncreated: 2026-01-01\n',
  'specs/core/spec.md': '# Spec\n',
})

function selectionStub(
  files: Readonly<Record<string, Readonly<Record<string, string>>>>,
  options: {
    readonly prList?: () => string
    readonly onCall?: (command: string, args: readonly string[]) => void
  } = {},
): Stub {
  const paths = Object.entries(files).flatMap(([change, entries]) =>
    Object.keys(entries).map((name) => `openspec/changes/${change}/${name}`),
  )
  return new Stub((command, args) => {
    if (command === 'git' && args[0] === 'fetch') return ok()
    if (command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref')
      return ok('main\n')
    if (command === 'git' && args[0] === 'rev-parse') return ok(`${SHA}\n`)
    if (command === 'git' && args[0] === 'ls-tree') return ok(paths.join('\0'))
    if (command === 'git' && args[0] === 'show') {
      const match = /^openspec\/changes\/([^/]+)\/(.+)$/u.exec(args[1]?.split(':')[1] ?? '')
      return ok(match?.[1] === undefined ? '' : (files[match[1]]?.[match[2] ?? ''] ?? ''))
    }
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return ok(options.prList?.() ?? '[]')
    }
    if (command === 'openspec' || /cmd(?:\.exe)?$/iu.test(command)) return ok()
    options.onCall?.(command, args)
    return ok()
  })
}

function appKeyPem(): string {
  return generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString()
}

function claimHarness(
  root: string,
  options: {
    readonly clock?: { readonly now: number }
  } = {},
): {
  readonly tool: ReturnType<typeof buildClaimTool>
  readonly seams: HostSeams
  readonly refs: Map<string, string>
  readonly clock: { now: number }
  readonly api: GithubApi
} {
  const clock = options.clock ?? { now: NOW }
  const refs = new Map<string, string>()
  const pem = appKeyPem()
  const api: GithubApi = {
    async request<T>(request: {
      readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
      readonly path: string
      readonly token: string
      readonly body?: unknown
    }): Promise<{ readonly status: number; readonly data: T }> {
      if (request.path.endsWith('/access_tokens')) {
        return { status: 201, data: { token: 'ghs_app', expires_at: '2099-01-01T00:00:00Z' } as T }
      }
      if (request.path === '/app') return { status: 200, data: { slug: 'dsh-agent' } as T }
      if (request.path.startsWith('/users/')) {
        return { status: 200, data: { id: 777, login: 'dsh-agent[bot]', type: 'Bot' } as T }
      }
      if (request.method === 'POST' && request.path === '/repos/owner/name/git/refs') {
        const body = request.body as { readonly ref?: string; readonly sha?: string }
        if (body.ref === undefined || body.sha === undefined) return { status: 422, data: {} as T }
        if (refs.has(body.ref)) return { status: 422, data: {} as T }
        refs.set(body.ref, body.sha)
        return { status: 201, data: { ref: body.ref, object: { sha: body.sha } } as T }
      }
      if (request.method === 'GET' && request.path.startsWith('/repos/owner/name/git/ref/')) {
        const ref = request.path.replace('/repos/owner/name/git/ref/', 'refs/')
        const sha = refs.get(ref)
        return sha === undefined
          ? { status: 404, data: {} as T }
          : { status: 200, data: { ref, object: { sha } } as T }
      }
      if (request.method === 'DELETE') {
        const ref = request.path.replace('/repos/owner/name/git/', '')
        const existed = refs.delete(ref)
        return { status: existed ? 204 : 404, data: {} as T }
      }
      return { status: 500, data: {} as T }
    },
  }
  const unused: CommandRunner = { run: () => Promise.resolve(failed('unused')) }
  const gh = new Stub((command, args) => {
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      const branch = args[args.indexOf('--head') + 1] ?? ''
      const change = branch.replace(/^automation\/impl\//u, '')
      const sha = refs.get(`refs/heads/automation/claim/${change}`) ?? ''
      return ok(
        JSON.stringify([
          {
            number: 77,
            state: 'OPEN',
            headRefName: branch,
            headRefOid: sha,
            author: { login: 'dsh-agent[bot]' },
          },
        ]),
      )
    }
    return failed('unused')
  })
  const seams: HostSeams = {
    resolveRoot: () => root,
    gh,
    openspec: unused,
    git: unused,
    api,
    credentials: {
      readRecord: () => Promise.resolve({ kind: 'grant' as const, payload: { privateKey: pem } }),
    },
    schedule: () => undefined,
    tools: undefined,
    readConfig: (path) => readBacklogConfig(path),
    now: () => clock.now,
  }
  return { tool: buildClaimTool(seams), seams, refs, clock, api }
}

// ---------------------------------------------------------------------------
// 13.1 / 13.2 selection, claims, and reservation lifetime
// ---------------------------------------------------------------------------

describe('implementation selection and claims regressions', () => {
  it('keeps the confirmed selection through select, plan, claim, and dispatch', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const files = { auth: completeFiles() }
    const git = selectionStub(files)
    const gh = git
    const openspec = git
    const tool = implementationTool(root, { git, gh, openspec })
    const selected = (await tool.execute({ action: 'select', runId: 'run-1' }, EXEC)) as {
      candidates: Array<{ change: string }>
    }
    expect(selected.candidates.map((candidate) => candidate.change)).toEqual(['auth'])
    const planned = (await tool.execute({ action: 'plan', runId: 'run-1' }, EXEC)) as {
      batch: Array<{ change: string }>
      selection: { candidates: Array<{ change: string }> }
    }
    expect(planned.batch.map((entry) => entry.change)).toEqual(['auth'])
    expect(planned.selection.candidates.map((entry) => entry.change)).toEqual(['auth'])
    const reservations = ((await readJournal(root))?.entries ?? []).filter(
      (entry) => entry.kind === 'reservation' && entry.change === 'auth',
    )
    expect(reservations.map((entry) => entry.phase).at(-1)).toBe('confirmed')
    const claims = claimHarness(root)
    const created = (await claims.tool.execute(
      { action: 'create', change: 'auth', sha: SHA, runId: 'run-1', ttlMinutes: 60 },
      EXEC,
    )) as { created?: boolean }
    expect(created.created).toBe(true)
    const dispatched = (await tool.execute(
      {
        action: 'dispatch',
        change: 'auth',
        sha: SHA,
        runId: 'run-1',
        lanes: ['1. One'],
      },
      EXEC,
    )) as { lanes: Array<{ tag: string }> }
    expect(dispatched.lanes.map((lane) => lane.tag)).toEqual(['auth#1'])
  })

  it('defers a label-driven issue whose completed apply belongs to another change', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const files = { next: completeFiles() }
    const git = selectionStub(files)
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
          stage: 'apply',
          event: 'event-old-apply',
          status: 'completed',
          at: '2026-01-01T00:00:00.000Z',
          change: 'previous',
        },
        {
          stage: 'propose',
          event: 'event-propose',
          status: 'completed',
          at: '2026-01-02T00:00:00.000Z',
          change: 'next',
        },
      ],
      deliveries: [],
      pendingWrites: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    })
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    const planned = (await tool.execute({ action: 'plan', runId: 'run-1' }, EXEC)) as {
      batch: Array<{ change: string }>
      selection: {
        candidates: Array<{ change: string }>
        skipped: Array<{ change: string; reason: string }>
      }
    }
    expect(planned.selection.candidates).toEqual([])
    expect(planned.batch).toEqual([])
    expect(planned.selection.skipped).toContainEqual({
      change: 'next',
      reason: 'label-driven wait',
      detail: "issue #7 awaits the owner's explicit openspec-apply request",
    })
  })

  it('excludes an open implementation PR found beyond the legacy 100-entry page', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const files = { auth: completeFiles() }
    const entries = Array.from({ length: 100 }, (_, index) => ({
      number: index + 1,
      headRefName: `other/branch-${String(index)}`,
      body: '',
    }))
    entries.push({ number: 101, headRefName: 'automation/impl/auth', body: 'Refs #7' })
    const git = selectionStub(files, { prList: () => JSON.stringify(entries) })
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    const planned = (await tool.execute({ action: 'plan', runId: 'run-1' }, EXEC)) as {
      batch: Array<{ change: string }>
      selection: { skipped: Array<{ change: string; reason: string; detail?: string }> }
    }
    expect(planned.batch).toEqual([])
    expect(planned.selection.skipped).toContainEqual({
      change: 'auth',
      reason: 'open implementation pull request',
      detail: '#101',
    })
  })

  it('blocks select and plan while an implementation publication is unsettled', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const files = { auth: completeFiles() }
    const git = selectionStub(files)
    await appendJournalEntry(root, {
      kind: 'publication',
      key: 'implementation-pr/auth',
      phase: 'attempted',
      runId: 'run-1',
      owner: { job: 'implementation', runId: 'run-1' },
      attempt: 'pub-1',
      change: 'auth',
      data: {
        destination: 'pr/implementation/auth',
        revision: SHA,
        branch: 'automation/impl/auth',
      },
    })
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    for (const action of ['select', 'plan'] as const) {
      const result = (await tool.execute({ action, runId: 'run-1' }, EXEC)) as {
        selection?: { skipped: Array<{ change: string; reason: string }> }
        skipped?: Array<{ change: string; reason: string }>
        batch?: unknown[]
      }
      const skipped = result.selection?.skipped ?? result.skipped ?? []
      expect(skipped).toContainEqual({
        change: 'auth',
        reason: 'pending publication',
        detail: 'implementation-pr/auth (attempted)',
      })
      if (action === 'plan') expect(result.batch).toEqual([])
    }
  })

  it('fails closed when the open pull-request inventory is incomplete', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const files = { auth: completeFiles() }
    const full = Array.from({ length: 1000 }, (_, index) => ({
      number: index + 1,
      headRefName: `other/branch-${String(index)}`,
      body: '',
    }))
    const git = selectionStub(files, { prList: () => JSON.stringify(full) })
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    await expect(tool.execute({ action: 'select', runId: 'run-1' }, EXEC)).rejects.toThrow(
      /inventory|incomplete|truncated/u,
    )
  })

  it('selects more than a hundred active changes without a file or change cap', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const files = Object.fromEntries(
      Array.from({ length: 101 }, (_, index) => {
        const name = `change-${String(index).padStart(3, '0')}`
        return [name, completeFiles(`Fixes #${String(index + 1)}\n`)]
      }),
    )
    const git = selectionStub(files)
    const tool = implementationTool(root, { git, gh: git, openspec: git })
    const selected = (await tool.execute({ action: 'select', runId: 'run-1' }, EXEC)) as {
      candidates: Array<{ change: string }>
    }
    expect(selected.candidates).toHaveLength(101)
  })
})

// ---------------------------------------------------------------------------
// 13.3 direct openspec-apply entry
// ---------------------------------------------------------------------------

function applyTimeline(events: readonly unknown[]): string {
  return JSON.stringify([events])
}

function labeled(
  id: number,
  actor: string,
  at: string,
  event: 'labeled' | 'unlabeled' = 'labeled',
): Record<string, unknown> {
  return {
    id,
    event,
    label: { name: 'openspec-apply' },
    actor: { login: actor },
    created_at: at,
  }
}

describe('direct openspec-apply entry regressions', () => {
  it('resolves the last apply-label change across all actors and rejects cancelled or foreign requests', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    let timeline: unknown[] = []
    let branch = 'main'
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok(`${branch}\n`)
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (args[0] === 'ls-tree') return ok('')
      if (args[0] === 'worktree' && args[1] === 'add') {
        const flag = args.indexOf('-b')
        if (flag >= 0) branch = args[flag + 1] ?? branch
        return ok()
      }
      if (args[0] === 'switch') {
        if (args[1] === '-c') branch = args[2] ?? branch
        return ok()
      }
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'api') {
        if (args.join(' ').includes('/timeline')) return ok(applyTimeline(timeline))
        if (args.join(' ').includes('/comments')) return ok(JSON.stringify([[]]))
        return ok('[]')
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return ok('[]')
    })
    const tool = implementationTool(root, { git, gh, openspec: git })
    const direct = (change: string) =>
      tool.execute(
        { action: 'direct-apply', change, issues: [7], runId: 'run-1' },
        EXEC,
      ) as Promise<{ ok: boolean; reason?: string; events?: Record<string, string> }>

    timeline = [labeled(501, 'owner', '2026-12-12T00:00:00Z')]
    timeline.push(labeled(502, 'stranger', '2026-12-12T00:01:00Z', 'unlabeled'))
    const cancelled = await direct('cancelled')
    expect(cancelled).toMatchObject({ ok: false })
    expect(cancelled.reason).toMatch(/no authenticated owner openspec-apply label event/u)

    timeline.push(labeled(503, 'stranger', '2026-12-12T00:02:00Z'))
    const foreign = await direct('foreign-relabel')
    expect(foreign).toMatchObject({ ok: false })
    expect(foreign.reason).toMatch(/no authenticated owner openspec-apply label event/u)

    timeline.push(labeled(504, 'owner', '2026-12-12T00:03:00Z'))
    const reapplied = await direct('reapplied')
    expect(reapplied).toMatchObject({ ok: true, events: { '7': '504' } })
  })

  it('refuses direct entry when another existing plan already covers the issue', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const files = { auth: completeFiles('Fixes #7\n') as Record<string, string> }
    const paths = Object.keys(files.auth).map((name) => `openspec/changes/auth/${name}`)
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
      if (args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (args[0] === 'ls-tree') return ok(paths.join('\0'))
      if (args[0] === 'show') {
        const match = /^openspec\/changes\/([^/]+)\/(.+)$/u.exec(args[1]?.split(':')[1] ?? '')
        return ok(match?.[1] === undefined ? '' : (files.auth[match[2] ?? ''] ?? ''))
      }
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'api' && args.join(' ').includes('/timeline')) {
        return ok(applyTimeline([labeled(501, 'owner', '2026-12-12T00:00:00Z')]))
      }
      if (command === 'gh' && args[0] === 'api') return ok(JSON.stringify([[]]))
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return ok('[]')
    })
    const result = await startDirectImplementation({
      root,
      config: readBacklogConfig(root),
      git,
      gh,
      token: 'token',
      runId: 'run-1',
      change: 'auth2',
      issues: [7],
      now: () => NOW,
      clock: CLOCK,
    })
    expect(result).toMatchObject({ ok: false })
    expect(result.reason).toMatch(/already on main|already exists.*receipt|receipt path/u)
    expect(git.calls.some((call) => call.args[0] === 'switch' || call.args[0] === 'branch')).toBe(
      false,
    )
    await expect(access(join(root, 'openspec', 'changes', 'auth2'))).rejects.toThrow()
  })

  it('refuses to change the checkout after the lock was handed off during the discussion read', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    let handedOff = false
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--verify') return failed()
      if (args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (args[0] === 'ls-tree') return ok('')
      if (args[0] === 'switch') return ok()
      return ok()
    })
    const gh = new Stub(async (command, args) => {
      if (command === 'gh' && args[0] === 'api') {
        if (args.join(' ').includes('/timeline')) {
          return ok(applyTimeline([labeled(501, 'owner', '2026-12-12T00:00:00Z')]))
        }
        if (args.join(' ').includes('/comments')) {
          if (!handedOff) {
            handedOff = true
            const held = await readCheckoutLock(root)
            await releaseCheckoutLock(root, 'run-1', 'implementation', held?.attempt ?? '')
            const lock = await acquireCheckoutLock({
              root,
              job: 'monitor',
              runId: 'monitor-run',
              git: new Stub((command2, args2) =>
                command2 === 'git' && args2[0] === 'rev-parse' ? ok('main\n') : ok(),
              ),
              ttlMs: 600_000,
              waitMs: 0,
              now: () => NOW,
            })
            expect(lock.acquired).toBe(true)
          }
          return ok(JSON.stringify([[]]))
        }
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') return ok('[]')
      return ok('[]')
    })
    const result = await startDirectImplementation({
      root,
      config: readBacklogConfig(root),
      git,
      gh,
      token: 'token',
      runId: 'run-1',
      change: 'lost-lock',
      issues: [7],
      now: () => NOW,
      clock: CLOCK,
    })
    expect(result).toMatchObject({ ok: false })
    expect(result.reason).toMatch(/checkout lock/u)
    expect(git.calls.some((call) => call.args[0] === 'switch')).toBe(false)
    await expect(access(join(root, 'openspec', 'changes', 'lost-lock'))).rejects.toThrow()
  })

  it('carries a direct authorization through claim, dispatch, and pull-request publication', async () => {
    const root = await tempRoot()
    const workspace = join(dirname(root), `${basename(root)}-change-direct`)
    await acquireRunLock(root, 'run-1')
    const change = 'direct'
    const plan = completeFiles('Fixes #7\n', '## 1. One\n\n- [ ] 1.1 Task\n')
    let diskFiles: Record<string, string> = { ...plan }
    const state = {
      branch: 'main',
      revision: SHA,
      branchExists: false,
    }
    const git = new Stub((command, args, options) => {
      if (command === 'openspec' || /cmd(?:\.exe)?$/iu.test(command)) return ok()
      if (command === 'gh') return ok('[]')
      if (command !== 'git') return ok()
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'remote' && args[1] === 'get-url') {
        return ok('https://github.com/owner/repo.git\n')
      }
      const inWorkspace = options?.cwd === workspace
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
        return ok(`${inWorkspace ? state.branch : 'main'}\n`)
      }
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return ok(`${inWorkspace ? state.revision : SHA}\n`)
      }
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--verify') {
        if (args.includes('--quiet')) {
          const ref = args[args.length - 1] ?? ''
          const implementationRef =
            ref === `automation/impl/${change}` || ref === `refs/heads/automation/impl/${change}`
          return implementationRef && state.branchExists ? ok(`${state.revision}\n`) : failed()
        }
        return args[2] === `automation/impl/${change}` && state.branchExists
          ? ok(`${state.revision}\n`)
          : failed()
      }
      if (args[0] === 'rev-parse') return ok(`${state.revision}\n`)
      if (args[0] === 'ls-tree') {
        const revision = args[4]
        if (revision !== SHA) {
          return ok(
            Object.keys(diskFiles)
              .map((name) => `openspec/changes/${change}/${name}`)
              .join('\0'),
          )
        }
        return ok('')
      }
      if (args[0] === 'show') {
        const spec = args[1] ?? ''
        if (spec.startsWith('origin/main:')) return ok('{"version":"1.0.0"}')
        const separator = spec.indexOf(':')
        const revision = spec.slice(0, separator)
        const path = spec.slice(separator + 1)
        if (path === 'package.json') return ok('{"version":"1.0.0"}')
        const prefix = `openspec/changes/${change}/`
        if (path.startsWith(prefix) && revision === state.revision) {
          const name = path.slice(prefix.length)
          const text = diskFiles[name]
          return text === undefined ? failed('missing') : ok(text)
        }
        return failed('missing')
      }
      if (args[0] === 'status') return ok('')
      if (args[0] === 'switch') {
        if (args[1] === '-c') {
          state.branch = args[2] ?? state.branch
          state.branchExists = true
          state.revision = SHA
          return ok()
        }
        state.branch = args[1] ?? state.branch
        return ok()
      }
      if (args[0] === 'branch') {
        state.branchExists = true
        return ok()
      }
      if (args[0] === 'merge-base') return ok()
      if (args[0] === 'worktree' && args[1] === 'list') {
        const worktreeBranch = state.branch.startsWith('automation/impl/') ? state.branch : 'main'
        return ok(
          `worktree ${root}\nbranch refs/heads/main\n\n${
            worktreeBranch === 'main'
              ? ''
              : `worktree ${workspace}\nbranch refs/heads/${worktreeBranch}\n\n`
          }`,
        )
      }
      if (args[0] === 'worktree' && args[1] === 'add') {
        const flag = args.indexOf('-b')
        if (flag >= 0 && args.includes(workspace)) {
          state.branch = args[flag + 1] ?? state.branch
          state.branchExists = true
        }
        return ok()
      }
      if (args[0] === 'worktree') return ok()
      if (args[0] === 'push') return ok()
      return ok()
    })
    const gh = new Stub((command, args) => {
      if (command !== 'gh') return ok()
      if (args[0] === 'api') {
        if (args.join(' ').includes('/timeline')) {
          return ok(applyTimeline([labeled(501, 'owner', '2026-12-12T00:00:00Z')]))
        }
        if (args.join(' ').includes('/comments')) return ok(JSON.stringify([[]]))
        return ok('[]')
      }
      if (args[0] === 'pr' && args[1] === 'list') return ok('[]')
      if (args[0] === 'pr' && args[1] === 'create') {
        return ok('https://github.com/owner/name/pull/77\n')
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return ok(
          JSON.stringify({
            number: 77,
            headRefName: `automation/impl/${change}`,
            baseRefName: 'main',
            headRefOid: state.revision,
            body: 'Refs #7',
            state: 'OPEN',
            url: 'https://github.com/owner/name/pull/77',
            labels: [{ name: 'automation' }, { name: 'openspec-change-applying' }],
            author: { login: 'dsh-agent[bot]' },
            headRepositoryOwner: { login: 'owner' },
            headRepository: { name: 'name', owner: { login: 'owner' } },
            baseRepository: { name: 'name', owner: { login: 'owner' } },
          }),
        )
      }
      return ok('[]')
    })
    const tool = implementationTool(root, { git, gh, openspec: git })
    const started = (await tool.execute(
      { action: 'direct-apply', change, issues: [7], runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; reason?: string }
    expect(started).toMatchObject({ ok: true })
    // The session prepares the full plan and commits it on the implementation branch.
    await writePlanFiles(workspace, change, plan)
    diskFiles = { ...plan }
    state.revision = H2
    const claims = claimHarness(root)
    expect(
      await claims.tool.execute(
        { action: 'create', change, sha: SHA, runId: 'run-1', ttlMinutes: 60 },
        EXEC,
      ),
    ).toMatchObject({ created: true })
    const dispatched = (await tool.execute(
      {
        action: 'dispatch',
        change,
        sha: SHA,
        runId: 'run-1',
        lanes: ['1. One'],
      },
      EXEC,
    )) as { lanes: Array<{ tag: string; worktree: string }> }
    expect(dispatched.lanes.map((lane) => lane.tag)).toEqual([`${change}#1`])
    await seedWorkspaceRuns(root, change)
    const assignment = JSON.parse(
      await readFile(join(root, '.dsh', 'backlog', 'implementation', `${change}.json`), 'utf8'),
    ) as { sha: string; claimAttempt?: string }
    expect(assignment.sha).toBe(H2)
    expect(assignment.claimAttempt).toBe((await readClaimRecord(root, change))?.attempt)
    // Finish the tasks, integrate, and open the implementation pull request.
    diskFiles = {
      ...plan,
      'tasks.md': '## 1. One\n\n- [x] 1.1 Task\n',
      'reviews/1.json': '{"verdict":"PASS"}\n',
    }
    await writeFile(
      join(workspace, 'openspec', 'changes', change, 'tasks.md'),
      diskFiles['tasks.md'] ?? '',
      'utf8',
    )
    await mkdir(join(workspace, 'openspec', 'changes', change, 'reviews'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', change, 'reviews', '1.json'),
      diskFiles['reviews/1.json'] ?? '',
      'utf8',
    )
    await writeFile(join(workspace, 'package.json'), '{"version":"1.0.0"}\n', 'utf8')
    const opened = (await tool.execute(
      { action: 'open', change, title: 'Direct implementation', runId: 'run-1' },
      EXEC,
    )) as { number: number; url: string; head: string }
    expect(opened).toMatchObject({
      number: 77,
      url: 'https://github.com/owner/name/pull/77',
      head: H2,
    })
    const journal = (await readJournal(root))?.entries ?? []
    expect(
      journal.some(
        (entry) =>
          entry.kind === 'publication' &&
          entry.phase === 'confirmed' &&
          entry.key === `implementation-pr/${change}`,
      ),
    ).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 13.2 / 13.4 / 13.5 / 13.6 dispatch, integration, and publication regressions
// ---------------------------------------------------------------------------

function pullRequestRecord(input: {
  readonly branch: string
  readonly head: string
  readonly number?: number
  readonly url?: string
  readonly body?: string
  readonly labels?: readonly string[]
  readonly author?: Record<string, unknown> | null
  readonly headRefName?: string
  readonly baseRefName?: string
  readonly state?: string
  readonly headRepositoryOwner?: string
  readonly headRepository?: string
  readonly headRepositoryName?: string
  readonly baseRepository?: string
  readonly includeHead?: boolean
}): Record<string, unknown> {
  return {
    number: input.number ?? 77,
    headRefName: input.headRefName ?? input.branch,
    baseRefName: input.baseRefName ?? 'main',
    ...(input.includeHead === false ? {} : { headRefOid: input.head }),
    body: input.body ?? 'Refs #7',
    state: input.state ?? 'OPEN',
    url: input.url ?? 'https://github.com/owner/name/pull/77',
    labels: (input.labels ?? ['automation', 'openspec-change-applying']).map((name) => ({ name })),
    ...(input.author === null ? {} : { author: input.author ?? { login: 'dsh-agent[bot]' } }),
    headRepositoryOwner: { login: input.headRepositoryOwner ?? 'owner' },
    headRepository: {
      name: input.headRepositoryName ?? 'name',
      owner: { login: input.headRepository ?? 'owner' },
    },
    baseRepository: {
      name: 'name',
      owner: { login: input.baseRepository ?? 'owner' },
    },
  }
}

interface WorkspaceEnv {
  readonly root: string
  readonly change: string
  readonly implementationWorktree: string
  readonly state: {
    branch: string
    revision: string
    branchExists: boolean
    files: Record<string, string>
  }
  readonly git: Stub
  readonly gh: Stub
  readonly tool: ReturnType<typeof buildImplementationTool>
  readonly now: () => number
}

async function makeWorkspace(
  options: {
    readonly change?: string
    readonly tasks?: string
    readonly now?: () => number
    readonly claim?:
      | false
      | {
          readonly runId: string
          readonly attempt: string
          readonly expiresAt: number
          readonly sha?: string
          readonly ttlMs?: number
        }
    readonly prList?: () => string
    readonly view?: (args: readonly string[]) => CommandResult
    readonly reviews?: (root: string) => ReviewStatusApi
  } = {},
): Promise<WorkspaceEnv> {
  const change = options.change ?? 'auth'
  const now = options.now ?? (() => NOW)
  const root = await tempRoot()
  const implementationWorktree = join(
    dirname(root),
    `${root.split(/[\\/]/u).pop()}-change-${change}`,
  )
  cleanups.push(async () => {
    await rm(implementationWorktree, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 20,
    })
  })
  await acquireRunLock(root, 'run-1', now)
  const files = completeFiles('Fixes #7\n', options.tasks ?? '## 1. One\n\n- [ ] 1.1 Task\n')
  await writePlanFiles(root, change, files)
  await writeFile(join(root, 'package.json'), '{"version":"1.0.0"}\n', 'utf8')
  if (options.claim !== false) {
    const claim = options.claim ?? {
      runId: 'run-1',
      attempt: 'claim-attempt',
      expiresAt: now() + 600_000,
    }
    await writeClaimRecord(root, {
      change,
      ref: `refs/heads/automation/claim/${change}`,
      sha: claim.sha ?? SHA,
      runId: claim.runId,
      attempt: claim.attempt,
      acquiredAt: now(),
      expiresAt: claim.expiresAt,
      ttlMs: claim.ttlMs ?? 600_000,
      refSha: claim.sha ?? SHA,
    })
  }
  await appendJournalEntry(root, {
    kind: 'reservation',
    key: `run-1/${change}/${SHA}`,
    phase: 'confirmed',
    runId: 'run-1',
    change,
    data: { sha: SHA },
  })
  const state: {
    branch: string
    revision: string
    branchExists: boolean
    files: Record<string, string>
  } = {
    branch: 'main',
    revision: SHA,
    branchExists: false,
    files: { ...files, 'package.json': '{"version":"1.0.0"}\n' },
  }
  const branch = `automation/impl/${change}`
  let implementationWorktreeAdded = false
  const git = new Stub((command, args) => {
    if (command === 'openspec' || /cmd(?:\.exe)?$/iu.test(command)) return ok()
    if (command !== 'git') return ok('[]')
    if (args[0] === 'fetch') return ok()
    if (args[0] === 'remote' && args[1] === 'get-url') {
      return ok('https://github.com/owner/name.git\n')
    }
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok(`${state.branch}\n`)
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return ok(`${state.revision}\n`)
    if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${SHA}\n`)
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      const ref = args[args.length - 1] ?? ''
      if ((ref === branch || ref === `refs/heads/${branch}`) && state.branchExists) {
        return ok(`${state.revision}\n`)
      }
      return failed()
    }
    if (args[0] === 'rev-parse') return ok(`${state.revision}\n`)
    if (args[0] === 'worktree' && args[1] === 'list') {
      return ok(
        `worktree ${root}\nbranch refs/heads/main\n\n${
          implementationWorktreeAdded
            ? `worktree ${implementationWorktree}\nbranch refs/heads/${branch}\n\n`
            : ''
        }`,
      )
    }
    if (args[0] === 'worktree' && args[1] === 'add') {
      if (!args.includes('-b')) implementationWorktreeAdded = true
      return ok()
    }
    if (args[0] === 'ls-tree') return ok('')
    if (args[0] === 'show') {
      const spec = args[1] ?? ''
      if (spec.startsWith('origin/main:')) return ok('{"version":"1.0.0"}')
      const separator = spec.indexOf(':')
      const path = spec.slice(separator + 1)
      if (path === 'package.json') return ok('{"version":"1.0.0"}')
      const prefix = `openspec/changes/${change}/`
      if (path.startsWith(prefix)) {
        const name = path.slice(prefix.length)
        const text = state.files[name]
        return text === undefined ? failed('missing') : ok(text)
      }
      return failed('missing')
    }
    if (args[0] === 'status') return ok('')
    if (args[0] === 'branch') {
      state.branchExists = true
      return ok()
    }
    if (args[0] === 'merge-base') return ok()
    if (args[0] === 'worktree') return ok()
    if (args[0] === 'push') return ok()
    return ok()
  })
  const gh = new Stub((command, args) => {
    if (command !== 'gh') return ok('[]')
    if (args[0] === 'pr' && args[1] === 'list') {
      return ok(options.prList?.() ?? '[]')
    }
    if (args[0] === 'pr' && args[1] === 'create') {
      return ok('https://github.com/owner/name/pull/77\n')
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      return (
        options.view?.(args) ??
        ok(
          JSON.stringify(
            pullRequestRecord({
              branch,
              head: state.revision,
            }),
          ),
        )
      )
    }
    return ok('[]')
  })
  const baseTool = implementationTool(
    root,
    { git, gh, openspec: git },
    options.reviews?.(root) ?? passingReviews(),
    receiptApi(),
    now,
  )
  const syncImplementationWorktree = async (): Promise<void> => {
    const changeDirectory = join(implementationWorktree, 'openspec', 'changes', change)
    await mkdir(join(changeDirectory, 'reviews'), { recursive: true })
    for (const [name, text] of Object.entries(state.files)) {
      if (name === 'package.json') continue
      const file = join(changeDirectory, name)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, text, 'utf8')
    }
    await writeFile(
      join(implementationWorktree, 'package.json'),
      state.files['package.json'] ?? '{"version":"1.0.0"}\n',
      'utf8',
    )
  }
  const tool: ReturnType<typeof buildImplementationTool> = {
    ...baseTool,
    async execute(args, exec) {
      const result = await baseTool.execute(args, exec)
      if (
        typeof args === 'object' &&
        args !== null &&
        (args as { action?: unknown }).action === 'dispatch'
      ) {
        await seedWorkspaceRuns(root, change)
        await syncImplementationWorktree()
      }
      return result
    },
  }
  return {
    root,
    change,
    implementationWorktree,
    state,
    git,
    gh,
    now,
    tool,
  }
}

async function seedWorkspaceRuns(
  root: string,
  change: string,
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

async function settleForOpen(
  workspace: WorkspaceEnv,
  options: { readonly reviewFile?: boolean } = {},
): Promise<void> {
  const { root, change, state, implementationWorktree } = workspace
  const checked = '- [x] 1.1 Task\n'
  state.files['tasks.md'] = checked
  await writeFile(join(root, 'openspec', 'changes', change, 'tasks.md'), checked, 'utf8')
  await mkdir(join(implementationWorktree, 'openspec', 'changes', change, 'reviews'), {
    recursive: true,
  })
  await writeFile(
    join(implementationWorktree, 'openspec', 'changes', change, 'tasks.md'),
    checked,
    'utf8',
  )
  if (options.reviewFile !== false) {
    state.files['reviews/1.json'] = '{"verdict":"PASS"}\n'
    await mkdir(join(root, 'openspec', 'changes', change, 'reviews'), { recursive: true })
    await writeFile(
      join(root, 'openspec', 'changes', change, 'reviews', '1.json'),
      '{"verdict":"PASS"}\n',
      'utf8',
    )
    await writeFile(
      join(implementationWorktree, 'openspec', 'changes', change, 'reviews', '1.json'),
      '{"verdict":"PASS"}\n',
      'utf8',
    )
  }
  state.branch = `automation/impl/${change}`
  state.branchExists = true
  state.revision = H2
}

describe('implementation dispatch and publication regressions', () => {
  it('bans publication after the live claim attempt moved to another run', async () => {
    const workspace = await makeWorkspace()
    const { root, change, tool } = workspace
    const dispatched = (await tool.execute(
      { action: 'dispatch', change, sha: SHA, runId: 'run-1', lanes: ['1. One'] },
      EXEC,
    )) as { lanes: Array<{ tag: string }> }
    expect(dispatched.lanes).toHaveLength(1)
    await settleForOpen(workspace)
    // Another run took ownership after expiry, before this run could publish.
    await writeClaimRecord(root, {
      change,
      ref: `refs/heads/automation/claim/${change}`,
      sha: SHA,
      runId: 'run-2',
      attempt: 'run-2-attempt',
      acquiredAt: NOW + 61_000,
      expiresAt: NOW + 61_000 + 600_000,
      ttlMs: 600_000,
      refSha: SHA,
    })
    const clock = workspace.now
    const later = (): number => clock() + 61_000
    const lateTool = implementationTool(
      root,
      { git: workspace.git, gh: workspace.gh, openspec: workspace.git },
      passingReviews(),
      receiptApi(),
      later,
    )
    await expect(
      lateTool.execute({ action: 'open', change, title: 'Implement auth', runId: 'run-1' }, EXEC),
    ).rejects.toThrow(/held by run "run-2"/u)
    expect(workspace.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    expect(
      workspace.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create'),
    ).toBe(false)
    const journal = (await readJournal(root))?.entries ?? []
    expect(
      journal.some(
        (entry) =>
          entry.kind === 'publication' &&
          entry.phase === 'confirmed' &&
          entry.key === `implementation-pr/${change}`,
      ),
    ).toBe(false)
  })

  it('keeps a long-running implementation claim alive through explicit renewal before publication', async () => {
    const clock = { now: NOW }
    const workspace = await makeWorkspace({
      now: () => clock.now,
      claim: false,
    })
    const { root, change, tool } = workspace
    const claims = claimHarness(root, { clock })
    expect(
      await claims.tool.execute(
        { action: 'create', change, sha: SHA, runId: 'run-1', ttlMinutes: 1 },
        EXEC,
      ),
    ).toMatchObject({ created: true })
    const dispatched = (await tool.execute(
      { action: 'dispatch', change, sha: SHA, runId: 'run-1', lanes: ['1. One'] },
      EXEC,
    )) as { lanes: Array<{ tag: string }> }
    expect(dispatched.lanes).toHaveLength(1)
    clock.now += 40_000
    expect(
      await claims.tool.execute({ action: 'renew', change, runId: 'run-1', ttlMinutes: 1 }, EXEC),
    ).toMatchObject({ renewed: true })
    clock.now += 40_000
    await settleForOpen(workspace)
    const opened = (await tool.execute(
      { action: 'open', change, title: 'Implement auth', runId: 'run-1' },
      EXEC,
    )) as { number: number }
    expect(opened.number).toBe(77)
  })

  it('refuses to reuse a lane worktree whose history does not contain the prepared commit', async () => {
    const root = await tempRoot()
    await acquireRunLock(root, 'run-1')
    const change = 'auth'
    await writePlanFiles(root, change, completeFiles('Fixes #7\n', '## 1. One\n\n- [ ] 1.1 Task\n'))
    await writeClaimRecord(root, {
      change,
      ref: `refs/heads/automation/claim/${change}`,
      sha: SHA,
      runId: 'run-1',
      attempt: 'claim-attempt',
      acquiredAt: NOW,
      expiresAt: NOW + 600_000,
      refSha: SHA,
    })
    await appendJournalEntry(root, {
      kind: 'reservation',
      key: `run-1/${change}/${SHA}`,
      phase: 'confirmed',
      runId: 'run-1',
      change,
      data: { sha: SHA },
    })
    const git = new Stub((command, args) => {
      if (command !== 'git') return ok()
      if (args[0] === 'fetch') return ok()
      if (args[0] === 'rev-parse' && args[1] === 'origin/main') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok('main\n')
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return ok(`${SHA}\n`)
      if (args[0] === 'rev-parse' && args[1] === '--verify') {
        if (args.includes('--quiet')) {
          const ref = args[args.length - 1] ?? ''
          if (ref === `refs/heads/automation/impl/${change}-lane-1`) return ok(`${H3}\n`)
          if (ref === `automation/impl/${change}`) return failed()
          return failed()
        }
        if (args[2] === `automation/impl/${change}`) return ok(`${SHA}\n`)
        return failed()
      }
      if (args[0] === 'rev-parse') return ok(`${SHA}\n`)
      if (args[0] === 'merge-base') {
        return failed('not an ancestor')
      }
      if (args[0] === 'show') {
        const path = args[1]?.split(':')[1] ?? ''
        const name = /^openspec\/changes\/auth\/(.+)$/u.exec(path)?.[1]
        if (name === 'tasks.md') return ok('## 1. One\n\n- [ ] 1.1 Task\n')
        return failed('missing')
      }
      return ok()
    })
    await expect(
      dispatchLanes({
        root,
        change,
        git,
        sha: SHA,
        lanes: ['1. One'],
        runId: 'run-1',
        receipts: receiptApi(),
        now: NOW,
        clock: CLOCK,
      }),
    ).rejects.toThrow(/does not contain the prepared commit/u)
    expect(
      git.calls.some(
        (call) => call.args[0] === 'worktree' && call.args[1] === 'add' && call.args.includes('-b'),
      ),
    ).toBe(false)
  }, 60_000)

  it('binds lane waits to the starting revision and rejects a previous PASS run', async () => {
    const workspace = await makeWorkspace()
    const { root, change, tool } = workspace
    await tool.execute(
      { action: 'dispatch', change, sha: SHA, runId: 'run-1', lanes: ['1. One'] },
      EXEC,
    )
    const lane = join(dirname(root), `${root.split(/[\\/]/u).pop()}-lane-${change}-1`)
    cleanups.push(async () => {
      await rm(lane, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    await mkdir(join(lane, '.dsh', 'workflows', 'runs'), { recursive: true })
    await writeFile(
      join(lane, '.dsh', 'workflows', 'runs', 'run-old.json'),
      JSON.stringify({
        id: 'run-old',
        createdAt: 1,
        definition: { id: 'task-review' },
        context: { name: change, section: '1' },
      }),
      'utf8',
    )
    const requests: AssignmentReviewRequest[] = []
    const reviews: ReviewStatusApi = {
      summaries: () => Promise.resolve({}),
      assignmentStatus: (worktree, request) => {
        requests.push(request)
        if (request.runId === 'run-new') {
          return Promise.resolve({
            status: 'current-pass' as const,
            current: true,
            kind: request.kind,
            change: request.change,
            worktree,
            checkedTaskIds: request.assignedTaskIds ?? [],
            runId: 'run-new',
            reason: 'current PASS of the new run',
          })
        }
        if (request.runId === undefined) {
          return Promise.resolve({
            status: 'current-pass' as const,
            current: true,
            kind: request.kind,
            change: request.change,
            worktree,
            checkedTaskIds: request.assignedTaskIds ?? [],
            runId: 'run-old',
            reason: 'old PASS from copied history',
          })
        }
        return Promise.resolve({
          status: 'pending' as const,
          current: false,
          kind: request.kind,
          change: request.change,
          worktree,
          reason: 'no new run',
        })
      },
    }
    const oldVerdict = await laneReviews({ root, change, reviews })
    expect(oldVerdict[0]?.verdict).toBe('PENDING')
    expect(requests[0]).toMatchObject({
      startingRevision: SHA,
      sectionKey: '1',
    })
    // A review run started after dispatch is the one the wait binds to.
    const assignedAt = Date.parse(
      ((await readJournal(root))?.entries ?? []).find(
        (entry) => entry.kind === 'assignment' && entry.change === change,
      )?.at ?? '',
    )
    await writeFile(
      join(lane, '.dsh', 'workflows', 'runs', 'run-new.json'),
      JSON.stringify({
        id: 'run-new',
        createdAt: assignedAt + 1_000,
        definition: { id: 'task-review' },
        context: { name: change, section: '1' },
      }),
      'utf8',
    )
    const freshVerdict = await laneReviews({ root, change, reviews })
    expect(freshVerdict[0]?.verdict).toBe('PASS')
    expect(requests.at(-1)).toMatchObject({ runId: 'run-new', startingRevision: SHA })
  })

  it('queues a fifth lane, merges later groups, and blocks opening when an earlier lane reports FINDINGS', async () => {
    const tasks = [1, 2, 3, 4, 5]
      .map((lane) => `## ${String(lane)}. Lane ${String(lane)}\n\n- [ ] ${String(lane)}.1 Task\n`)
      .join('\n')
    const verdicts: Record<string, 'PASS' | 'FINDINGS'> = {
      '1': 'PASS',
      '2': 'PASS',
      '3': 'PASS',
      '4': 'PASS',
      '5': 'PASS',
    }
    const reviews = passingReviews({
      status: (workspace, request) =>
        Promise.resolve({
          status:
            (verdicts[request.sectionKey ?? ''] ?? 'PASS') === 'PASS'
              ? ('current-pass' as const)
              : ('current-findings' as const),
          current: (verdicts[request.sectionKey ?? ''] ?? 'PASS') === 'PASS',
          kind: request.kind,
          change: request.change,
          worktree: workspace,
          checkedTaskIds: request.assignedTaskIds ?? [],
          reason: 'test lane verdict',
        }),
    })
    const workspace = await makeWorkspace({ tasks, reviews: () => reviews })
    const { root, change, state, tool } = workspace
    const titles = ['1. Lane 1', '2. Lane 2', '3. Lane 3', '4. Lane 4', '5. Lane 5']
    const first = (await tool.execute(
      { action: 'dispatch', change, sha: SHA, runId: 'run-1', lanes: titles },
      EXEC,
    )) as { lanes: Array<{ tag: string; title: string }>; reviewStarts: unknown[] }
    expect(first.lanes).toHaveLength(4)
    expect(first.reviewStarts).toHaveLength(4)
    const assignmentFile = join(root, '.dsh', 'backlog', 'implementation', `${change}.json`)
    const afterFirst = JSON.parse(await readFile(assignmentFile, 'utf8')) as {
      lanes: Array<{ tag: string }>
      queued?: Array<{ title: string }>
    }
    expect(afterFirst.lanes.map((lane) => lane.tag)).toEqual([
      `${change}#1`,
      `${change}#2`,
      `${change}#3`,
      `${change}#4`,
    ])
    expect(afterFirst.queued?.map((lane) => lane.title)).toEqual(['5. Lane 5'])
    const partial = (await tool.execute({ action: 'status', change }, EXEC)) as {
      reviews: Array<{ unit: string; verdict: string }>
      advance: { done: boolean }
    }
    expect(partial.advance.done).toBe(false)
    expect(partial.reviews).toContainEqual({
      change,
      unit: '5. Lane 5',
      verdict: 'PENDING',
    })
    const second = (await tool.execute(
      { action: 'dispatch', change, sha: SHA, runId: 'run-1', lanes: ['5. Lane 5'] },
      EXEC,
    )) as { lanes: Array<{ tag: string }> }
    expect(second.lanes.map((lane) => lane.tag)).toEqual([`${change}#5`])
    const mergedAssignment = JSON.parse(await readFile(assignmentFile, 'utf8')) as {
      lanes: Array<{ tag: string }>
      assignments: Array<{ lane: number }>
      queued?: unknown[]
    }
    expect(mergedAssignment.lanes.map((lane) => lane.tag)).toEqual([
      `${change}#1`,
      `${change}#2`,
      `${change}#3`,
      `${change}#4`,
      `${change}#5`,
    ])
    expect(mergedAssignment.assignments.map((entry) => entry.lane)).toEqual([1, 2, 3, 4, 5])
    expect(mergedAssignment.queued).toBeUndefined()
    const status = (await tool.execute({ action: 'status', change }, EXEC)) as {
      reviews: Array<{ unit: string; verdict: string }>
      advance: { done: boolean }
    }
    expect(status.advance.done).toBe(true)
    expect(status.reviews).toHaveLength(5)
    // Rewriting tasks.md on the integration branch does not drop the group's assignment.
    await settleForOpen(workspace)
    state.files['tasks.md'] = tasks
    verdicts['1'] = 'FINDINGS'
    const changed = (await tool.execute({ action: 'status', change }, EXEC)) as {
      advance: { done: boolean; stop?: { unit: string; verdict: string } }
    }
    expect(changed.advance).toMatchObject({
      done: false,
      stop: { unit: '1. Lane 1', verdict: 'FINDINGS' },
    })
    await expect(
      tool.execute({ action: 'open', change, title: 'Implement auth', runId: 'run-1' }, EXEC),
    ).rejects.toThrow(/reported FINDINGS/u)
    expect(workspace.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    expect(
      workspace.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create'),
    ).toBe(false)
  })

  it('refuses publication when integrated inputs no longer match the reviewed evidence', async () => {
    const workspace = await makeWorkspace()
    const { root, change, tool } = workspace
    await tool.execute(
      { action: 'dispatch', change, sha: SHA, runId: 'run-1', lanes: ['1. One'] },
      EXEC,
    )
    await settleForOpen(workspace)
    const statusChecks = new Map<string, number>()
    const checkedReview = passingReviews({
      status: (workspacePath, request) => {
        const count = (statusChecks.get(workspacePath) ?? 0) + 1
        statusChecks.set(workspacePath, count)
        return Promise.resolve(
          count > 1
            ? {
                status: 'stale' as const,
                current: false,
                kind: request.kind,
                change: request.change,
                worktree: workspacePath,
                reason: 'the settled review digest does not match the current reviewed inputs',
              }
            : {
                status: 'current-pass' as const,
                current: true,
                kind: request.kind,
                change: request.change,
                worktree: workspacePath,
                checkedTaskIds: request.assignedTaskIds ?? [],
                reason: 'lane worktree still matches the reviewed inputs',
              },
        )
      },
    })
    const guarded = implementationTool(
      root,
      { git: workspace.git, gh: workspace.gh, openspec: workspace.git },
      checkedReview,
      receiptApi(),
      workspace.now,
    )
    await expect(
      guarded.execute({ action: 'open', change, title: 'Implement auth', runId: 'run-1' }, EXEC),
    ).rejects.toThrow(/integrated inputs.*do not match a current task-review PASS/u)
    expect(workspace.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
    expect(
      workspace.gh.calls.some((call) => call.args[0] === 'pr' && call.args[1] === 'create'),
    ).toBe(false)
  })

  it('dispatches individual tasks outside sections alongside their section with unique lane ids', async () => {
    const workspace = await makeWorkspace({
      tasks: '- [ ] 1.1 Loose\n\n## 2. Section\n\n- [ ] 2.1 Inside\n',
    })
    const { change, tool } = workspace
    const dispatched = (await tool.execute(
      { action: 'dispatch', change, sha: SHA, runId: 'run-1', lanes: ['2. Section'] },
      EXEC,
    )) as {
      lanes: Array<{ tag: string; kind?: string; title: string }>
      reviewStarts: Array<{ section?: string; task?: string }>
    }
    expect(dispatched.lanes).toHaveLength(2)
    expect(new Set(dispatched.lanes.map((lane) => lane.tag)).size).toBe(2)
    expect(dispatched.lanes.map((lane) => lane.kind).sort()).toEqual(['section', 'task'])
    expect(dispatched.reviewStarts).toHaveLength(2)
    expect(dispatched.reviewStarts.some((start) => start.section === '2. Section')).toBe(true)
    expect(dispatched.reviewStarts.some((start) => typeof start.task === 'string')).toBe(true)
  })

  it('refuses pull-request confirmation when GitHub reports another head commit', async () => {
    const workspace = await makeWorkspace({
      view: () =>
        ok(
          JSON.stringify(
            pullRequestRecord({
              branch: 'automation/impl/auth',
              head: H3,
            }),
          ),
        ),
    })
    const { root, change, tool } = workspace
    await tool.execute(
      { action: 'dispatch', change, sha: SHA, runId: 'run-1', lanes: ['1. One'] },
      EXEC,
    )
    await settleForOpen(workspace)
    await expect(
      tool.execute({ action: 'open', change, title: 'Implement auth', runId: 'run-1' }, EXEC),
    ).rejects.toThrow(/read back head .*not the published commit/u)
    const journal = (await readJournal(root))?.entries ?? []
    expect(
      journal.some(
        (entry) =>
          entry.kind === 'publication' &&
          entry.phase === 'confirmed' &&
          entry.key === `implementation-pr/${change}`,
      ),
    ).toBe(false)
  })

  it('refuses ambiguous recovery and foreign pull-request identity', async () => {
    const ambiguous = await makeWorkspace({
      prList: () =>
        JSON.stringify([
          { number: 77, headRefName: 'automation/impl/auth', body: 'Refs #7' },
          { number: 78, headRefName: 'automation/impl/auth', body: 'Refs #7' },
        ]),
    })
    const { root, change, tool } = ambiguous
    await tool.execute(
      { action: 'dispatch', change, sha: SHA, runId: 'run-1', lanes: ['1. One'] },
      EXEC,
    )
    await settleForOpen(ambiguous)
    await appendJournalEntry(root, {
      kind: 'publication',
      key: `implementation-pr/${change}`,
      phase: 'attempted',
      runId: 'run-1',
      owner: { job: 'implementation', runId: 'run-1' },
      attempt: 'pr-attempt',
      change,
      data: {
        destination: `pr/implementation/${change}`,
        revision: H2,
        branch: `automation/impl/${change}`,
        issues: [7],
      },
    })
    await expect(
      tool.execute({ action: 'open', change, title: 'Implement auth', runId: 'run-1' }, EXEC),
    ).rejects.toThrow(/2 open implementation pull requests/u)
    expect(
      ((await readJournal(root))?.entries ?? []).some(
        (entry) => entry.kind === 'publication' && entry.phase === 'confirmed',
      ),
    ).toBe(false)

    for (const variant of [
      {
        name: 'foreign head repository',
        record: pullRequestRecord({
          branch: 'automation/impl/auth',
          head: H2,
          headRepository: 'stranger',
        }),
        error: /not in the expected repository/u,
      },
      {
        name: 'missing author',
        record: pullRequestRecord({
          branch: 'automation/impl/auth',
          head: H2,
          author: null,
        }),
        error: /not authored by the app/u,
      },
      {
        name: 'missing stage label',
        record: pullRequestRecord({
          branch: 'automation/impl/auth',
          head: H2,
          labels: ['automation'],
        }),
        error: /missing the "openspec-change-applying" label/u,
      },
      {
        name: 'missing exact head',
        record: pullRequestRecord({
          branch: 'automation/impl/auth',
          head: H2,
          includeHead: false,
        }),
        error: /read back head missing/u,
      },
      {
        name: 'unexpected issue reference',
        record: pullRequestRecord({
          branch: 'automation/impl/auth',
          head: H2,
          body: 'Refs #7\nRefs #8',
        }),
        error: /unexpected issue references/u,
      },
    ]) {
      const workspace = await makeWorkspace({
        prList: () =>
          JSON.stringify([{ number: 77, headRefName: 'automation/impl/auth', body: 'Refs #7' }]),
        view: () => ok(JSON.stringify(variant.record)),
      })
      const { root: caseRoot, change: caseChange, tool: caseTool } = workspace
      await caseTool.execute(
        {
          action: 'dispatch',
          change: caseChange,
          sha: SHA,
          runId: 'run-1',
          lanes: ['1. One'],
        },
        EXEC,
      )
      await settleForOpen(workspace)
      await appendJournalEntry(caseRoot, {
        kind: 'publication',
        key: `implementation-pr/${caseChange}`,
        phase: 'attempted',
        runId: 'run-1',
        owner: { job: 'implementation', runId: 'run-1' },
        attempt: 'pr-attempt',
        change: caseChange,
        data: {
          destination: `pr/implementation/${caseChange}`,
          revision: H2,
          branch: `automation/impl/${caseChange}`,
          issues: [7],
        },
      })
      await expect(
        caseTool.execute(
          {
            action: 'open',
            change: caseChange,
            title: 'Implement auth',
            runId: 'run-1',
          },
          EXEC,
        ),
        variant.name,
      ).rejects.toThrow(variant.error)
      expect(
        ((await readJournal(caseRoot))?.entries ?? []).some(
          (entry) => entry.kind === 'publication' && entry.phase === 'confirmed',
        ),
      ).toBe(false)
    }
  })

  it('keeps an expired publication unresolved when the recovered pull request head differs', async () => {
    const root = await tempRoot()
    const clock = { now: NOW }
    await acquireLease({
      root,
      job: 'implementation',
      runId: 'run-1',
      ttlMs: 1_000,
      now: () => clock.now,
    })
    await appendJournalEntry(root, {
      kind: 'publication',
      key: 'implementation-pr/auth',
      phase: 'attempted',
      runId: 'run-1',
      owner: { job: 'implementation', runId: 'run-1' },
      attempt: 'r1-attempt',
      change: 'auth',
      data: {
        destination: 'pr/implementation/auth',
        revision: H2,
        branch: 'automation/impl/auth',
        issues: [7],
      },
    })
    clock.now += 60_000
    await acquireRunLock(root, 'run-2', () => clock.now)
    const stub = new Stub((command, args) => {
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
        return ok(JSON.stringify(pullRequestRecord({ branch: 'automation/impl/auth', head: H3 })))
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
        return ok(JSON.stringify([{ number: 77, state: 'OPEN' }]))
      }
      if (command === 'git' && args[0] === 'fetch') return ok()
      if (command === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') {
        return ok(`${SHA}\n`)
      }
      if (command === 'git' && args[0] === 'ls-tree') return ok('')
      return ok()
    })
    const tool = implementationTool(
      root,
      { git: stub, gh: stub, openspec: stub },
      passingReviews(),
      receiptApi(),
      () => clock.now,
    )
    await tool.execute({ action: 'select', runId: 'run-2' }, EXEC)
    const journal = (await readJournal(root))?.entries ?? []
    expect(
      journal.some(
        (entry) =>
          entry.kind === 'publication' &&
          entry.phase === 'confirmed' &&
          entry.key === 'implementation-pr/auth',
      ),
    ).toBe(false)
    expect(journal.some((entry) => entry.kind === 'lease' && entry.phase === 'consumed')).toBe(
      false,
    )
  })
})

describe('assignment review run binding regressions', () => {
  it('keeps a new assignment PENDING for an old PASS before and after pruneRuns', async () => {
    const root = await tempRoot()
    const change = 'show-review-status'
    const laneDir = await mkdtemp(join(tmpdir(), 'backlog-lane-run-binding-'))
    cleanups.push(async () => {
      await rm(laneDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    const markdown = '## Runtime\n\n- [x] 1.1 One\n'
    const taskFile = join(laneDir, 'openspec', 'changes', change, 'tasks.md')
    await mkdir(dirname(taskFile), { recursive: true })
    await writeFile(taskFile, markdown, 'utf8')
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: laneDir, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'lane-test')
    git('config', 'user.email', 'lane-test@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    const laneHead = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: laneDir,
      encoding: 'utf8',
    }).trim()
    const specDigest = (await currentSpecDigest(laneDir, change)) as string
    const tree = await reviewInputTree(
      laneDir,
      { dir: join(laneDir, 'openspec', 'changes', change) },
      defaultGit,
      AbortSignal.timeout(10_000),
    )
    const parsed = resolveTaskSection(markdown, 'Runtime', change)
    const section = {
      key: parsed.key,
      title: parsed.title,
      headingOrdinal: parsed.headingOrdinal,
      recordId: sectionRecordId(parsed.key),
      covered: parsed.covered.map((task) => ({
        id: task.id,
        number: task.number,
        text: task.text,
      })),
      unchecked: parsed.unchecked.map((task) => ({
        id: task.id,
        number: task.number,
        text: task.text,
      })),
    }
    const digest = sectionReviewDigest(section, specDigest, tree)
    const oldRunId = 'run-old-00000001'
    const newRunId = 'run-new-00000002'
    const recordPath = join(
      laneDir,
      '.dsh',
      'workflows',
      'records',
      'task-review',
      change,
      'tasks',
      `${section.recordId}.json`,
    )
    const writeSectionRecord = async (runId: string, time: string): Promise<void> => {
      await mkdir(dirname(recordPath), { recursive: true })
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
            section: parsed.key,
            sectionTitle: parsed.title,
            headingOrdinal: 1,
            taskIds: [taskIdOf('One')],
            reviewedTasks: section.covered,
            workspace: laneDir,
            reviewedWorktree: laneDir,
            reviewedRevision: digest,
            digest,
            verdict: 'PASS',
            findings: [],
            target: { provider: 'codex-subagent' },
            reviewer: 'reviewer',
            session: 'session-1',
            runId,
            time,
            settledAt: time,
          },
          null,
          2,
        )}\n`,
        'utf8',
      )
    }
    const auth = HostAuth.fromKey('test-backlog-section14-prune-key')
    const writeReviewRun = async (runId: string, now: number): Promise<void> => {
      const run = createRun({
        definition: { id: 'task-review', name: 'Task review', version: 1 },
        trigger: 'fs.change',
        session: 'session-1',
        workspace: laneDir,
        context: {
          name: change,
          taskId: section.recordId,
          section: parsed.key,
          sectionTitle: parsed.title,
          taskIds: [taskIdOf('One')],
        },
        steps: ['review', 'complete-review'],
        now,
        id: runId,
      })
      await writeRun(
        laneDir,
        {
          ...run,
          status: 'completed',
          steps: run.steps.map((step) => ({ ...step, state: 'done' })),
        },
        auth,
      )
    }
    const definitions = loadShippedDefinitions()
    const options = {
      runGit: defaultGit,
      definitions,
      authenticatedRun: async (target: string, runId: string) =>
        readAuthenticatedRun(target, runId, auth),
    }
    const reviews: ReviewStatusApi = {
      summaries: () => Promise.resolve({}),
      assignmentStatus: (workspace, request) => assignmentReviewStatus(workspace, request, options),
    }
    const assignmentKey = `${change}/${laneHead}/1/1.1`
    const fact = await appendJournalEntry(root, {
      kind: 'assignment',
      key: assignmentKey,
      phase: 'confirmed',
      runId: 'run-1',
      change,
      at: '2026-11-01T12:00:00.000Z',
      data: {
        section: 1,
        heading: parsed.title,
        sectionKey: parsed.key,
        worktree: laneDir,
        tasks: ['1.1'],
        taskIds: [taskIdOf('One')],
        expectedTaskIds: [taskIdOf('One')],
        kind: 'section',
        revision: laneHead,
        startingRevision: laneHead,
        branch: `automation/impl/${change}-lane-1`,
        worker: `lane-${change}-1`,
        tag: `${change}#1`,
      },
    })
    const assignmentFile = join(root, '.dsh', 'backlog', 'implementation', `${change}.json`)
    await mkdir(dirname(assignmentFile), { recursive: true })
    await writeFile(
      assignmentFile,
      `${JSON.stringify(
        {
          change,
          sha: laneHead,
          runId: 'run-1',
          assignments: [{ lane: 1, key: assignmentKey }],
          lanes: [
            {
              change,
              lane: 1,
              title: parsed.title,
              branch: `automation/impl/${change}-lane-1`,
              worktree: laneDir,
              worker: `lane-${change}-1`,
              tag: `${change}#1`,
              kind: 'section',
            },
          ],
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    expect(fact.entry.at).toBe('2026-11-01T12:00:00.000Z')

    // An old signed PASS from October never completes a November assignment.
    await writeSectionRecord(oldRunId, '2026-10-01T12:00:00.000Z')
    await writeReviewRun(oldRunId, Date.parse('2026-10-01T12:00:00.000Z'))
    expect((await laneReviews({ root, change, reviews }))[0]?.verdict).toBe('PENDING')
    const beforePrune = JSON.parse(await readFile(assignmentFile, 'utf8')) as {
      assignments: Array<{ reviewRunId?: string }>
    }
    expect(beforePrune.assignments[0]?.reviewRunId).toBeUndefined()

    // The standard retention cleanup removes the old run metadata; the old
    // PASS record survives, but it still must not complete the assignment.
    const pruned = await pruneRuns(laneDir, {
      auth,
      retentionMs: 30 * 24 * 60 * 60 * 1000,
      now: Date.now() + 31 * 24 * 60 * 60 * 1000,
    })
    expect(pruned.removed).toContain(oldRunId)
    const hostWithoutRun = await assignmentReviewStatus(
      laneDir,
      {
        change,
        worktree: laneDir,
        startingRevision: laneHead,
        kind: 'section',
        sectionKey: parsed.key,
        headingOrdinal: 1,
        assignedTaskIds: [taskIdOf('One')],
      },
      options,
    )
    expect(hostWithoutRun).toMatchObject({ status: 'pending', current: false })
    const afterPrune = await laneReviews({ root, change, reviews })
    expect(afterPrune[0]?.verdict).toBe('PENDING')
    expect(advanceLanes(afterPrune).done).toBe(false)

    // A review run actually started for the assignment is persisted on the
    // assignment and survives the pruning of its own run metadata.
    await writeSectionRecord(newRunId, '2026-11-02T12:00:00.000Z')
    await writeReviewRun(newRunId, Date.parse('2026-11-02T12:00:00.000Z'))
    const bound = await laneReviews({ root, change, reviews })
    expect(bound[0]?.verdict).toBe('PASS')
    const stored = JSON.parse(await readFile(assignmentFile, 'utf8')) as {
      assignments: Array<{ reviewRunId?: string }>
    }
    expect(stored.assignments[0]?.reviewRunId).toBe(newRunId)
    expect(
      ((await readJournal(root))?.entries ?? [])
        .filter((entry) => entry.kind === 'assignment' && entry.change === change)
        .sort((left, right) => right.seq - left.seq)[0]?.data?.['reviewRunId'],
    ).toBe(newRunId)

    const prunedNew = await pruneRuns(laneDir, {
      auth,
      retentionMs: 30 * 24 * 60 * 60 * 1000,
      now: Date.now() + 31 * 24 * 60 * 60 * 1000,
    })
    expect(prunedNew.removed).toContain(newRunId)
    expect((await laneReviews({ root, change, reviews }))[0]?.verdict).toBe('PASS')
  }, 120_000)
})
