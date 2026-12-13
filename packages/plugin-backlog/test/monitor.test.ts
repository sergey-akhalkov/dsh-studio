import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandResult, CommandRunner } from '../src/host/command.ts'
import { parseBacklogConfig } from '../src/host/config.ts'
import type { GithubApi } from '../src/host/github.ts'
import type { AutomationReceiptApi, ReviewStatusApi } from '../src/host/implementation.ts'
import {
  acceptedMonitorApproval,
  buildMonitorTool,
  ignoredReviewLines,
  type MonitorEntry,
  monitorChecksGreen,
  planMonitor,
} from '../src/host/monitor.ts'
import {
  readApproval,
  readMonitorRecord,
  writeApproval,
  writeIdentity,
  writeMonitorRecord,
  writePresentation,
} from '../src/host/state.ts'

const NOW = Date.parse('2026-01-01T12:00:00.000Z')
const HEAD = 'a'.repeat(40)
const NEXT = 'b'.repeat(40)
const PRESENTED_AT = '2026-01-01T00:00:00.000Z'
const APPROVED_AT = '2026-01-01T01:00:00.000Z'
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'backlog-monitor-'))
  cleanups.push(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return directory
}

function ok(stdout = ''): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

class Stub implements CommandRunner {
  readonly calls: Array<{ readonly args: readonly string[] }> = []

  constructor(
    private readonly handle: (command: string, args: readonly string[]) => CommandResult,
  ) {}

  run(command: string, args: readonly string[]): Promise<CommandResult> {
    this.calls.push({ args: [...args] })
    return Promise.resolve(this.handle(command, args))
  }
}

interface ApiCall {
  readonly method: string
  readonly path: string
  readonly body?: unknown
}

class Api implements GithubApi {
  readonly calls: ApiCall[] = []

  constructor(
    private readonly handle: (
      method: string,
      path: string,
      body?: unknown,
    ) => {
      readonly status: number
      readonly data: unknown
    },
  ) {}

  request<T>(request: {
    readonly method: string
    readonly path: string
    readonly body?: unknown
  }): Promise<{ readonly status: number; readonly data: T }> {
    this.calls.push({
      method: request.method,
      path: request.path,
      ...(request.body === undefined ? {} : { body: request.body }),
    })
    return Promise.resolve(
      this.handle(request.method, request.path, request.body) as {
        readonly status: number
        readonly data: T
      },
    )
  }
}

const IDENTITY = { appLogin: 'dsh-agent[bot]', ownerLogin: 'owner' }
const REPOSITORY = 'owner/repo'

function greenChecks() {
  return [{ name: 'ci', status: 'completed', conclusion: 'success' as const }]
}

function entry(overrides: Partial<MonitorEntry> = {}): MonitorEntry {
  return {
    pullRequest: {
      number: 5,
      headRefName: 'automation/change/auth',
      headRefOid: HEAD,
      baseRefName: 'main',
      author: IDENTITY.appLogin,
      headRepositoryOwner: 'owner',
      mergeable: 'MERGEABLE',
    },
    reviews: [
      {
        id: 5,
        login: 'owner',
        state: 'APPROVED',
        commitId: HEAD,
        submittedAt: APPROVED_AT,
      },
    ],
    comments: [],
    checks: greenChecks(),
    presentation: { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 },
    receipt: 'match',
    integration: false,
    ...overrides,
  }
}

function plan(
  overrides: Partial<MonitorEntry> = {},
  extra: { readonly created?: number; readonly escalated?: boolean } = {},
) {
  return planMonitor({
    entries: [entry(overrides)],
    identity: IDENTITY,
    repository: REPOSITORY,
    now: extra.created ?? NOW,
    escalationShown: extra.escalated === true ? new Set([5]) : undefined,
  })[0]
}

describe('monitor review filter', () => {
  it('accepts only the owner approval on the presented head after the presentation', () => {
    expect(
      acceptedMonitorApproval({
        reviews: entry().reviews,
        presentation: entry().presentation,
        ...IDENTITY,
      }),
    ).toMatchObject({ id: 5 })
    const lines = ignoredReviewLines({
      reviews: [
        {
          id: 1,
          login: 'dsh-agent[bot]',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: APPROVED_AT,
        },
        { id: 2, login: 'stranger', state: 'APPROVED', commitId: HEAD, submittedAt: APPROVED_AT },
        {
          id: 3,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: '2025-12-31T23:59:00.000Z',
        },
        { id: 4, login: 'owner', state: 'APPROVED', commitId: NEXT, submittedAt: APPROVED_AT },
      ],
      presentation: entry().presentation,
      ...IDENTITY,
    })
    expect(lines.join('\n')).toContain("app's own")
    expect(lines.join('\n')).toContain('foreign account')
    expect(lines.join('\n')).toContain('before the presentation')
    expect(lines.join('\n')).toContain('another head')
    expect(
      acceptedMonitorApproval({
        reviews: [
          {
            id: 9,
            login: 'dsh-agent[bot]',
            state: 'APPROVED',
            commitId: HEAD,
            submittedAt: APPROVED_AT,
          },
        ],
        presentation: entry().presentation,
        ...IDENTITY,
      }),
    ).toBeUndefined()
  })

  it('treats a changes-requested review and an owner comment as a remark', () => {
    const remark = plan({
      reviews: [
        {
          id: 6,
          login: 'owner',
          state: 'CHANGES_REQUESTED',
          commitId: HEAD,
          submittedAt: '2026-01-01T02:00:00.000Z',
        },
      ],
    })
    expect(remark?.action).toBe('update')
    const comment = plan({
      comments: [
        { id: 7, login: 'owner', createdAt: '2026-01-01T02:00:00.000Z' },
        { id: 8, login: 'dsh-agent[bot]', createdAt: '2026-01-01T03:00:00.000Z' },
      ],
    })
    expect(comment?.action).toBe('update')
    expect(comment?.ignored).toEqual([])
  })

  it('ignores an approval before the presentation and a new head invalidates the old one', () => {
    const early = plan({
      reviews: [
        {
          id: 5,
          login: 'owner',
          state: 'APPROVED',
          commitId: HEAD,
          submittedAt: '2025-12-31T00:00:00.000Z',
        },
      ],
    })
    expect(early?.action).toBe('wait')
    const moved = plan({
      pullRequest: { ...entry().pullRequest, headRefOid: NEXT },
    })
    expect(moved?.action).toBe('present')
  })

  it('recognises the app in the GitHub CLI format and still refuses foreign authors and forks', () => {
    const cliApp = plan({ pullRequest: { ...entry().pullRequest, author: 'app/dsh-agent' } })
    expect(cliApp?.kind).toBe('proposal')
    expect(cliApp?.action).toBe('approve')
    // The foreign-author and fork refusals stay.
    expect(plan({ pullRequest: { ...entry().pullRequest, author: 'stranger' } })?.action).toBe(
      'ignore',
    )
    expect(
      plan({ pullRequest: { ...entry().pullRequest, headRepositoryOwner: 'fork' } })?.action,
    ).toBe('ignore')
  })
})

describe('monitor decisions', () => {
  it('signs once, then merges a proposal only with the approved head and green checks', () => {
    expect(plan()?.action).toBe('approve')
    expect(
      plan({
        monitor: { processedReviews: [5] },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      })?.action,
    ).toBe('merge')
    expect(
      plan({
        checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }],
        monitor: { processedReviews: [5] },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      })?.action,
    ).toBe('wait')
  })

  it('never merges an unknown branch prefix', () => {
    const decision = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'feature/foreign' },
      monitor: { processedReviews: [5] },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
    })
    expect(decision?.kind).toBe('unknown')
    expect(decision?.action).toBe('ignore')
  })

  it('waits for the archive commit approval and the receipt before archiving', () => {
    const implementation = (overrides: Partial<MonitorEntry> = {}) =>
      plan({
        pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
        monitor: { processedReviews: [5], failures: 0 },
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
        integration: true,
        ...overrides,
      })
    expect(implementation()?.action).toBe('archive')
    expect(implementation({ integration: false })?.action).toBe('review')
    expect(implementation({ receipt: 'mismatch' })?.action).toBe('wait')
    expect(implementation({ receipt: 'mismatch', monitor: undefined })?.action).toBe('approve')
    const awaitingH2 = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      monitor: {
        processedReviews: [5],
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: HEAD,
          h2: HEAD,
          archivedAt: new Date(NOW).toISOString(),
        },
      },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
    })
    expect(awaitingH2?.action).toBe('merge')
    const unapprovedH2 = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      reviews: [],
      monitor: {
        archive: {
          change: 'auth',
          pullRequest: 5,
          h1: HEAD,
          h2: HEAD,
          archivedAt: new Date(NOW).toISOString(),
        },
      },
    })
    expect(unapprovedH2?.action).toBe('wait')
  })

  it('starts the integration review for a recorded H1 and never waits for a start nobody does', () => {
    const approved = {
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      monitor: { processedReviews: [5], failures: 0 },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
    }
    expect(plan({ ...approved, integration: false })?.action).toBe('review')
    expect(plan({ ...approved, integration: true })?.action).toBe('archive')
  })

  it('does not update for a remark that the approval or the archive already processed', () => {
    const oldRemark = {
      id: 9,
      login: 'owner',
      state: 'CHANGES_REQUESTED' as const,
      commitId: HEAD,
      submittedAt: '2026-01-01T02:00:00.000Z',
      body: 'please fix this',
    }
    const implementation = {
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      reviews: [...entry().reviews, oldRemark],
    }
    // Without a processing boundary the old remark asks for another update.
    expect(plan(implementation)?.action).toBe('update')
    expect(
      plan({
        ...implementation,
        monitor: {
          processedReviews: [5],
          remarksProcessedAt: '2026-01-01T02:30:00.000Z',
        },
        integration: true,
        approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      })?.action,
    ).toBe('archive')
    // The reviewer's archive sequence: a 09:15 remark, H1 approved, the archive
    // at 09:50, H2 presented at 10:00. The archived head waits for its own
    // approval instead of updating for the old remark.
    expect(
      plan({
        pullRequest: {
          ...entry().pullRequest,
          headRefName: 'automation/impl/auth',
          headRefOid: NEXT,
        },
        reviews: [{ ...oldRemark, commitId: NEXT, submittedAt: '2026-01-01T09:15:00.000Z' }],
        presentation: {
          headSha: NEXT,
          presentedAt: '2026-01-01T10:00:00.000Z',
          commentId: 2,
        },
        monitor: {
          processedReviews: [5],
          archive: {
            change: 'auth',
            pullRequest: 5,
            h1: HEAD,
            h2: NEXT,
            archivedAt: '2026-01-01T09:50:00.000Z',
          },
          remarksProcessedAt: '2026-01-01T09:50:00.000Z',
        },
      })?.action,
    ).toBe('wait')
  })

  it('unarchives a late remark and updates a conflicting branch', () => {
    const archive = {
      change: 'auth',
      pullRequest: 5,
      h1: HEAD,
      h2: HEAD,
      archivedAt: '2026-01-01T01:30:00.000Z',
    }
    const late = plan({
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      reviews: [
        {
          id: 9,
          login: 'owner',
          state: 'CHANGES_REQUESTED',
          commitId: HEAD,
          submittedAt: '2026-01-01T02:00:00.000Z',
        },
      ],
      monitor: { archive },
    })
    expect(late?.action).toBe('unarchive')
    expect(
      plan({ pullRequest: { ...entry().pullRequest, mergeable: 'CONFLICTING' } })?.action,
    ).toBe('update')
  })

  it('escalates a stall or a repeated failure once', () => {
    const red = [{ name: 'ci', status: 'completed', conclusion: 'failure' as const }]
    expect(plan({ checks: red, monitor: { failures: 1 } })?.action).toBe('wait')
    expect(plan({ checks: red, monitor: { failures: 2 } })?.action).toBe('escalate')
    expect(
      plan({ checks: red, monitor: { failures: 2, escalatedAt: new Date(NOW).toISOString() } })
        ?.action,
    ).toBe('wait')
    const stalled = plan(
      { reviews: [] },
      { created: Date.parse(PRESENTED_AT) + 25 * 60 * 60 * 1000 },
    )
    expect(stalled?.action).toBe('escalate')
  })

  it('maps checks and coverage without a verdict of its own', () => {
    expect(monitorChecksGreen(greenChecks())).toBe(true)
    expect(monitorChecksGreen([])).toBe(false)
    expect(monitorChecksGreen([{ name: 'ci', status: 'in_progress', conclusion: null }])).toBe(
      false,
    )
  })
})

// ---------------------------------------------------------------------------
// Write actions
// ---------------------------------------------------------------------------

interface Harness {
  readonly root: string
  readonly api: Api
  readonly gh: Stub
  readonly git: Stub
  readonly receipts: AutomationReceiptApi & { readonly issued: unknown[] }
  readonly reviews: ReviewStatusApi
  readonly tool: ReturnType<typeof buildMonitorTool>
}

async function harness(
  options: {
    readonly checks?: unknown
    readonly reviews?: unknown
    readonly comments?: unknown
    readonly headRefName?: string
    readonly headRefOid?: string
    /** A head the test can move, for a branch the automation pushed again. */
    readonly headHolder?: { value: string }
    readonly author?: string
    readonly headRepositoryOwner?: string
    readonly mergeable?: string
    /** Whether the workflows receipt check accepts the current head. */
    readonly receiptVerified?: boolean
  } = {},
): Promise<Harness> {
  const root = await tempRoot()
  await writeIdentity(root, {
    appLogin: IDENTITY.appLogin,
    ownerLogin: IDENTITY.ownerLogin,
    monitorLogin: IDENTITY.appLogin,
  })
  const api = new Api((method, path) => {
    if (method === 'GET' && path.includes('/reviews')) {
      return {
        status: 200,
        data: options.reviews ?? [
          {
            id: 5,
            user: { login: 'owner' },
            state: 'APPROVED',
            commit_id: HEAD,
            submitted_at: APPROVED_AT,
          },
        ],
      }
    }
    if (method === 'GET' && path.includes('/issues/') && path.includes('/comments')) {
      return { status: 200, data: options.comments ?? [] }
    }
    if (method === 'GET' && path.includes('/check-runs')) {
      return { status: 200, data: { check_runs: options.checks ?? greenChecks() } }
    }
    if (method === 'POST' && path.includes('/comments')) {
      return { status: 201, data: { id: 71 } }
    }
    return { status: 404, data: {} }
  })
  const gh = new Stub((command, args) => {
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return ok(
        JSON.stringify([
          {
            number: 5,
            headRefName: options.headRefName ?? 'automation/impl/auth',
            headRefOid: options.headHolder?.value ?? options.headRefOid ?? HEAD,
            baseRefName: 'main',
            author: { login: options.author ?? IDENTITY.appLogin },
            headRepositoryOwner: { login: options.headRepositoryOwner ?? 'owner' },
            mergeable: options.mergeable ?? 'MERGEABLE',
          },
        ]),
      )
    }
    return ok()
  })
  const git = new Stub((command, args) =>
    command === 'git' && args[0] === 'remote' && args[1] === 'get-url'
      ? ok('https://github.com/owner/repo.git\n')
      : ok(),
  )
  const issued: unknown[] = []
  // A signature the Host signs then verifies, as the real service does.
  const receiptState = { verified: options.receiptVerified !== false }
  const receipts = {
    issued,
    verify: () =>
      Promise.resolve(
        receiptState.verified
          ? { ok: true as const, digest: 'a'.repeat(64), kind: 'adoption' }
          : {
              ok: false as const,
              reason: 'the signed receipt digest differs from the current whole-spec PASS digest',
            },
      ),
    planDigest: () => Promise.resolve('a'.repeat(64)),
    issue: (input: unknown) => {
      issued.push(input)
      receiptState.verified = true
      return Promise.resolve({ ok: true as const, digest: 'a'.repeat(64), kind: 'adoption' })
    },
  }
  const reviews: ReviewStatusApi = {
    summaries: () => Promise.resolve({}),
    integrationPass: () => Promise.resolve(true),
  }
  const config = { ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }
  const tool = buildMonitorTool({
    resolveRoot: () => root,
    gh,
    git,
    token: () => Promise.resolve('app-token'),
    api,
    receipts: () => receipts,
    reviews: () => reviews,
    readConfig: () => config,
    now: () => NOW,
  })
  return { root, api, gh, git, receipts, reviews, tool }
}

const EXEC = { agent: { session: { header: { cwd: '' } } } } as unknown as Parameters<
  ReturnType<typeof buildMonitorTool>['execute']
>[1]

describe('monitor write actions', () => {
  it('presents the head and records the comment id', async () => {
    const { api, tool } = await harness()
    const result = (await tool.execute({ action: 'present', pullRequest: 5 }, EXEC)) as {
      presented: { headSha: string; commentId?: number }
    }
    expect(result.presented).toMatchObject({ headSha: HEAD, commentId: 71 })
    expect(api.calls.some((call) => call.method === 'POST')).toBe(true)
  })

  it('records the owner approval and lets the Host sign the receipt', async () => {
    const { root, receipts, tool } = await harness({ receiptVerified: false })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const result = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      digest: string
    }
    if (!result.ok) throw new Error(JSON.stringify(result))
    expect(result.ok).toBe(true)
    expect(receipts.issued).toHaveLength(1)
    expect(receipts.issued[0]).toMatchObject({
      workspace: root,
      change: 'auth',
      presentation: { headSha: HEAD },
      ownerLogin: 'owner',
      appLogin: 'dsh-agent[bot]',
    })
    expect(await readApproval(root, 5)).toMatchObject({ commitSha: HEAD, reviewId: 5 })
    expect((await readMonitorRecord(root, 5))?.processedReviews).toEqual([5])
  })

  it('scans the app pull request in the GitHub CLI login format and refuses a foreign author', async () => {
    const own = await harness({ author: 'app/dsh-agent' })
    const scannedOwn = (await own.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scannedOwn.decisions[0]?.action).toBe('present')
    const foreign = await harness({ author: 'stranger' })
    const scannedForeign = (await foreign.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scannedForeign.decisions[0]?.action).toBe('ignore')
  })

  it('scans an archived head without updating for an already processed remark', async () => {
    const current = await harness({
      headRefOid: NEXT,
      reviews: [
        {
          id: 9,
          user: { login: 'owner' },
          state: 'CHANGES_REQUESTED',
          commit_id: NEXT,
          submitted_at: '2026-01-01T02:00:00.000Z',
          body: 'an old remark',
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: NEXT,
      presentedAt: '2026-01-01T10:00:00.000Z',
      commentId: 1,
    })
    await writeMonitorRecord(current.root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: NEXT,
        archivedAt: '2026-01-01T09:50:00.000Z',
      },
      remarksProcessedAt: '2026-01-01T09:50:00.000Z',
    })
    const scanned = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    // The pre-archive remark never re-triggers an update; the head waits for the
    // owner's H2 approval.
    expect(scanned.decisions[0]?.action).toBe('wait')
  })

  it('returns the explicit integration-review start for a recorded H1', async () => {
    const current = await harness()
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const approved = (await current.tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(approved.ok).toBe(true)
    // The archive needs a current integration PASS, and only this tool names the
    // explicit start that produces it.
    current.reviews.integrationPass = () => Promise.resolve(false)
    const scan = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scan.decisions[0]?.action).toBe('review')
    const started = (await current.tool.execute({ action: 'review', pullRequest: 5 }, EXEC)) as {
      reviewStart?: { definition: string; change: string }
      command?: string
    }
    expect(started.reviewStart).toEqual({ definition: 'integration-review', change: 'auth' })
    expect(started.command).toContain('definitionId: "integration-review"')
    current.reviews.integrationPass = () => Promise.resolve(true)
    const after = (await current.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(after.decisions[0]?.action).toBe('archive')
  })

  it('fetches the live base and hands a remark to the agent instead of re-pushing the same head', async () => {
    const current = await harness({
      reviews: [
        {
          id: 9,
          user: { login: 'owner' },
          state: 'CHANGES_REQUESTED',
          commit_id: HEAD,
          submitted_at: '2026-01-01T02:00:00.000Z',
          body: 'rename the field',
        },
      ],
    })
    await writePresentation(current.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: current.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const result = (await current.tool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as {
      ok: boolean
      unchanged?: boolean
      fixRequired?: boolean
      remark?: { body?: string }
    }
    expect(result).toMatchObject({ ok: true, unchanged: true, fixRequired: true })
    expect(result.remark?.body).toBe('rename the field')
    // The base is fetched live before the merge, and a no-op update pushes nothing.
    expect(
      current.git.calls.some(
        (call) => call.args[0] === 'fetch' && call.args.some((arg) => arg.startsWith('main:')),
      ),
    ).toBe(true)
    expect(current.git.calls.some((call) => call.args[0] === 'push')).toBe(false)
  })

  it('merges a proposal only after the presented head approval and green checks', async () => {
    const { root, gh, tool } = await harness({ headRefName: 'automation/change/auth' })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    // No approval yet: the merge refuses and gh merge is never called.
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
    await writeApproval(root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(root, 5, { processedReviews: [5] })
    const merged = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(true)
    expect(gh.calls.some((call) => call.args[1] === 'merge' && call.args[2] === '5')).toBe(true)

    const red = await harness({
      headRefName: 'automation/change/auth',
      checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }],
    })
    await writePresentation(red.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(red.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    expect(await red.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(red.gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
  })

  it('merges the implementation archive commit only once H2 is approved', async () => {
    const { root, gh, tool } = await harness()
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    await writeApproval(root, 5, { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT })
    await writeMonitorRecord(root, 5, {
      processedReviews: [5],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: HEAD,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    const merged = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(true)
    const call = gh.calls.find((entry) => entry.args[1] === 'merge')
    expect(call?.args).toContain('--match-head-commit')
    expect(call?.args).toContain(HEAD)
    expect(call?.args).toContain('--merge')
  })

  it('records the H2 approval without signing a second receipt', async () => {
    const { root, receipts, tool } = await harness()
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    await writeMonitorRecord(root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: HEAD,
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    const approved = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reviewId: number
    }
    expect(approved).toMatchObject({ ok: true, reviewId: 5 })
    expect(receipts.issued).toHaveLength(0)
    expect(await readApproval(root, 5)).toMatchObject({ commitSha: HEAD })
  })

  it('updates a conflicting branch with a base merge and never a force-push', async () => {
    const conflictHarness = await harness({ mergeable: 'CONFLICTING' })
    await writePresentation(conflictHarness.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    const gitResponses = (command: string, args: readonly string[]) =>
      command === 'git' && args[0] === 'merge'
        ? { exitCode: 1, stdout: '', stderr: 'conflict' }
        : command === 'git' && args[0] === 'remote' && args[1] === 'get-url'
          ? ok('https://github.com/owner/repo.git\n')
          : ok()
    const conflictGit = new Stub(gitResponses)
    const conflictTool = buildMonitorTool({
      resolveRoot: () => conflictHarness.root,
      gh: conflictHarness.gh,
      git: conflictGit,
      token: () => Promise.resolve('app-token'),
      api: conflictHarness.api,
      receipts: () => conflictHarness.receipts,
      reviews: () => conflictHarness.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, conflictHarness.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    // The update path needs the run checkout lock.
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root: conflictHarness.root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const refused = (await conflictTool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; conflict?: boolean }
    expect(refused).toMatchObject({ ok: false, conflict: true })
    expect(
      conflictGit.calls.some((call) => call.args[0] === 'merge' && call.args[1] === '--abort'),
    ).toBe(true)
    expect(conflictGit.calls.some((call) => call.args[0] === 'push')).toBe(false)

    // An archived branch whose recorded h2 is stale updates and then carries the
    // new head, so the next decision is the owner's approval.
    await writeMonitorRecord(conflictHarness.root, 5, {
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: 'c'.repeat(40),
        archivedAt: new Date(NOW).toISOString(),
      },
    })
    let headReads = 0
    const updatedGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse'
        ? ok(`${headReads++ === 0 ? HEAD : NEXT}\n`)
        : command === 'git' && args[0] === 'remote' && args[1] === 'get-url'
          ? ok('https://github.com/owner/repo.git\n')
          : ok(),
    )
    const updatedTool = buildMonitorTool({
      resolveRoot: () => conflictHarness.root,
      gh: conflictHarness.gh,
      git: updatedGit,
      token: () => Promise.resolve('app-token'),
      api: conflictHarness.api,
      receipts: () => conflictHarness.receipts,
      reviews: () => conflictHarness.reviews,
      readConfig: () => ({
        ...parseBacklogConfig(undefined, conflictHarness.root),
        repository: 'owner/repo',
      }),
      now: () => NOW,
    })
    const updated = (await updatedTool.execute(
      { action: 'update', pullRequest: 5, runId: 'run-1' },
      EXEC,
    )) as { ok: boolean; head: string }
    expect(updated).toMatchObject({ ok: true, head: NEXT })
    expect(
      updatedGit.calls.some(
        (call) => call.args[0] === 'fetch' && call.args.some((arg) => arg.startsWith('main:')),
      ),
    ).toBe(true)
    // The archived branch carries the new head, so the next decision is the
    // owner's H2 approval instead of another update.
    expect((await readMonitorRecord(conflictHarness.root, 5))?.archive?.h2).toBe(NEXT)
    const push = updatedGit.calls.find((call) => call.args[0] === 'push')
    expect(push?.args[1]).toBe('https://github.com/owner/repo.git')
    expect(push?.args.join(' ')).not.toContain('--force')
  })

  it('escalates once and posts no second comment', async () => {
    const { root, api, tool } = await harness()
    const first = (await tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated: boolean
    }
    const second = (await tool.execute({ action: 'escalate', pullRequest: 5 }, EXEC)) as {
      escalated: boolean
    }
    expect(first.escalated).toBe(true)
    expect(second.escalated).toBe(false)
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    expect((await readMonitorRecord(root, 5))?.escalatedAt).toBeDefined()
  })

  it('scans every open automation pull request and reports the decision', async () => {
    const { root, tool } = await harness()
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ number: number; action: string }>
    }
    expect(scanned.decisions.map((decision) => decision.number)).toEqual([5])
    expect(scanned.decisions[0]?.action).toBe('approve')
  })

  it('moves a re-planned change from the A/B refusal through the B approval to the archive', async () => {
    const { root, receipts, tool } = await harness({ receiptVerified: false })
    const implementation = {
      pullRequest: { ...entry().pullRequest, headRefName: 'automation/impl/auth' },
      monitor: { failures: 0 },
      approval: { reviewId: 5, commitSha: HEAD, approvedAt: APPROVED_AT },
      integration: true,
    }
    // Plan B is approved but the receipt still signs plan A: the archive waits.
    expect(plan({ ...implementation, receipt: 'mismatch' })?.action).toBe('approve')
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const signed = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(signed.ok).toBe(true)
    expect(receipts.issued).toHaveLength(1)
    // With the B receipt current and the integration PASS present, the archive resumes.
    expect(
      plan({
        ...implementation,
        monitor: { processedReviews: [5], failures: 0 },
        receipt: 'match',
      })?.action,
    ).toBe('archive')
  })

  it('records the review commit, never a later head, and refuses the H1 approval for H2', async () => {
    const reviews: unknown[] = [
      {
        id: 5,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: HEAD,
        submitted_at: APPROVED_AT,
      },
    ]
    const { root, gh, tool } = await harness({
      headRefName: 'automation/change/auth',
      headRefOid: NEXT,
      reviews,
    })
    // H1 was presented and approved; the head is already H2.
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const early = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
      reason?: string
    }
    expect(early.ok).toBe(false)
    expect(early.reason).toContain('present')
    expect(await readApproval(root, 5)).toBeUndefined()
    const merged = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(merged.ok).toBe(false)
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)

    // H2 is presented and then approved by its own review: the merge proceeds.
    const presented = (await tool.execute({ action: 'present', pullRequest: 5 }, EXEC)) as {
      presented: { headSha: string; presentedAt: string }
    }
    expect(presented.presented.headSha).toBe(NEXT)
    reviews.splice(0, reviews.length, {
      id: 6,
      user: { login: 'owner' },
      state: 'APPROVED',
      commit_id: NEXT,
      submitted_at: new Date(Date.parse(presented.presented.presentedAt) + 60_000).toISOString(),
    })
    const approved = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(approved.ok).toBe(true)
    expect(await readApproval(root, 5)).toMatchObject({ reviewId: 6, commitSha: NEXT })
    const after = (await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(after.ok).toBe(true)
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(true)
  })

  it('refuses a merge under a later owner remark or a dismissed approval', async () => {
    const archive = {
      change: 'auth',
      pullRequest: 5,
      h1: HEAD,
      h2: HEAD,
      archivedAt: '2026-01-01T00:30:00.000Z',
    }
    const comments: unknown[] = []
    const remark = await harness({ comments })
    await writePresentation(remark.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(remark.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(remark.root, 5, { processedReviews: [5], archive })
    // No remark yet: the merge is allowed and passes the expected head.
    const scan = (await remark.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scan.decisions[0]?.action).toBe('merge')
    expect(await remark.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: true,
    })
    // The owner's later comment arrives after the archive commit: the planner
    // now says unarchive, and the merge never reaches `gh pr merge` again.
    comments.push({ id: 9, user: { login: 'owner' }, created_at: '2026-01-01T02:00:00.000Z' })
    const late = (await remark.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(late.decisions[0]?.action).toBe('unarchive')
    const refused = (await remark.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(refused.ok).toBe(false)
    expect(remark.gh.calls.filter((call) => call.args[1] === 'merge')).toHaveLength(1)

    // A dismissed review leaves only the stored approval record, which the merge
    // must not treat as the current permission.
    const dismissed = await harness({
      reviews: [
        {
          id: 5,
          user: { login: 'owner' },
          state: 'DISMISSED',
          commit_id: HEAD,
          submitted_at: APPROVED_AT,
        },
      ],
    })
    await writePresentation(dismissed.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(dismissed.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(dismissed.root, 5, {
      processedReviews: [5],
      archive: { ...archive, h1: HEAD, h2: HEAD },
    })
    const dismissedScan = (await dismissed.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(dismissedScan.decisions[0]?.action).not.toBe('merge')
    expect(await dismissed.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(dismissed.gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
  })

  it('signs and merges nothing before the check set arrives, then does once it is green', async () => {
    const checks: unknown[] = []
    const { root, gh, receipts, tool } = await harness({
      headRefName: 'automation/change/auth',
      checks,
      receiptVerified: false,
    })
    await writePresentation(root, 5, { headSha: HEAD, presentedAt: PRESENTED_AT, commentId: 1 })
    const empty = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(empty.ok).toBe(false)
    expect(receipts.issued).toHaveLength(0)
    expect(await readApproval(root, 5)).toBeUndefined()
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    // A check run arrives green: the same approval now signs and merges.
    checks.push(...greenChecks())
    const signed = (await tool.execute({ action: 'approve', pullRequest: 5 }, EXEC)) as {
      ok: boolean
    }
    expect(signed.ok).toBe(true)
    expect(receipts.issued).toHaveLength(1)
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: true,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(true)
  })

  it('never automates a pull request by another author or from another repository', async () => {
    const foreignAuthor = await harness({ author: 'dev' })
    await writePresentation(foreignAuthor.root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(foreignAuthor.root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    const scanned = (await foreignAuthor.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('ignore')
    const posts = foreignAuthor.api.calls.filter((call) => call.method === 'POST')
    expect(posts).toHaveLength(0)
    expect(
      await foreignAuthor.tool.execute({ action: 'present', pullRequest: 5 }, EXEC),
    ).toMatchObject({ ok: false })
    expect(
      await foreignAuthor.tool.execute({ action: 'approve', pullRequest: 5 }, EXEC),
    ).toMatchObject({ ok: false })
    expect(
      await foreignAuthor.tool.execute({ action: 'merge', pullRequest: 5 }, EXEC),
    ).toMatchObject({ ok: false })
    expect(foreignAuthor.gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
    expect(foreignAuthor.api.calls.filter((call) => call.method === 'POST')).toHaveLength(0)

    const fork = await harness({ headRepositoryOwner: 'someone-else' })
    const forkScan = (await fork.tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(forkScan.decisions[0]?.action).toBe('ignore')
  })

  it('does not merge a proposal whose receipt was replaced after the approval', async () => {
    const { root, gh, tool } = await harness({ receiptVerified: false })
    await writePresentation(root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(root, 5, {
      reviewId: 5,
      commitSha: HEAD,
      approvedAt: APPROVED_AT,
    })
    await writeMonitorRecord(root, 5, { processedReviews: [5] })
    // The Host's verify now refuses: the stored signature is not the current plan.
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('wait')
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)
  })

  it('unarchives a late remark over a later approval and requires a new cycle', async () => {
    const reviews: unknown[] = [
      {
        id: 5,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: HEAD,
        submitted_at: APPROVED_AT,
      },
      {
        id: 6,
        user: { login: 'owner' },
        state: 'CHANGES_REQUESTED',
        commit_id: HEAD,
        submitted_at: '2026-01-01T02:30:00.000Z',
      },
      {
        id: 7,
        user: { login: 'owner' },
        state: 'APPROVED',
        commit_id: HEAD,
        submitted_at: '2026-01-01T03:00:00.000Z',
      },
    ]
    const headHolder = { value: HEAD }
    const {
      root,
      gh,
      api,
      receipts,
      reviews: reviewStatus,
      tool,
    } = await harness({
      reviews,
      headHolder,
    })
    await writePresentation(root, 5, {
      headSha: HEAD,
      presentedAt: PRESENTED_AT,
      commentId: 1,
    })
    await writeApproval(root, 5, {
      reviewId: 7,
      commitSha: HEAD,
      approvedAt: '2026-01-01T03:00:00.000Z',
    })
    await writeMonitorRecord(root, 5, {
      processedReviews: [5, 7],
      archive: {
        change: 'auth',
        pullRequest: 5,
        h1: HEAD,
        h2: HEAD,
        archivedAt: '2026-01-01T02:00:00.000Z',
      },
    })
    // The later approval does not hide the remark that followed the archive.
    const scanned = (await tool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(scanned.decisions[0]?.action).toBe('unarchive')
    expect(await tool.execute({ action: 'merge', pullRequest: 5 }, EXEC)).toMatchObject({
      ok: false,
    })
    expect(gh.calls.some((call) => call.args[1] === 'merge')).toBe(false)

    // The restore step restores the change and pushes a new head; the next poll
    // sees an unapproved head and presents it instead of merging the old one.
    await mkdir(join(root, 'openspec', 'changes', 'archive', '2026-01-01-auth'), {
      recursive: true,
    })
    await writeFile(
      join(root, 'openspec', 'changes', 'archive', '2026-01-01-auth', 'proposal.md'),
      'Fixes #7\n',
      'utf8',
    )
    const { acquireCheckoutLock } = await import('../src/host/state.ts')
    const lockGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' ? ok('automation/impl/auth\n') : ok(),
    )
    await acquireCheckoutLock({
      root,
      job: 'monitor',
      runId: 'run-1',
      git: lockGit,
      ttlMs: 600_000,
      waitMs: 0,
      now: () => NOW,
    })
    const restoreGit = new Stub((command, args) =>
      command === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref'
        ? ok('automation/impl/auth\n')
        : command === 'git' && args[0] === 'rev-parse'
          ? ok(`${NEXT}\n`)
          : command === 'git' && args[0] === 'remote' && args[1] === 'get-url'
            ? ok('https://github.com/owner/repo.git\n')
            : ok(),
    )
    const restoreTool = buildMonitorTool({
      resolveRoot: () => root,
      gh,
      git: restoreGit,
      token: () => Promise.resolve('app-token'),
      api,
      receipts: () => receipts,
      reviews: () => reviewStatus,
      readConfig: () => ({ ...parseBacklogConfig(undefined, root), repository: 'owner/repo' }),
      now: () => NOW,
    })
    expect(
      await restoreTool.execute({ action: 'unarchive', pullRequest: 5, runId: 'run-1' }, EXEC),
    ).toMatchObject({ ok: true, head: NEXT })
    expect(restoreGit.calls.some((call) => call.args[0] === 'mv')).toBe(true)
    headHolder.value = NEXT
    const after = (await restoreTool.execute({ action: 'scan' }, EXEC)) as {
      decisions: Array<{ action: string }>
    }
    expect(after.decisions[0]?.action).toBe('present')
    expect(await readMonitorRecord(root, 5).then((record) => record?.archive)).toBeUndefined()
  })
})
